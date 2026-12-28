"use strict";

const { pool } = require("./db");
const { normalizeWhatsappNumber } = require("../utils/whatsappPhoneNormalization");
const {
  normalizeCustomerAddress, normaliseUserId, isBsuid, safeUsername,
} = require("../utils/whatsappCustomerIdentity");

function digits(value, label) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^[0-9]+$/.test(text)) throw new Error(label + " must be numeric.");
  return text;
}
function customerId(value) {
  const address = normalizeCustomerAddress(value);
  if (!address) throw new Error("Invalid WhatsApp customer address.");
  return address;
}
function positiveId(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error("A positive integer ID is required.");
  }
  return number;
}

// Pending is not an Inbox contact. Do NOT initiate AI, follow-up, billing or
// outbound work from this reservation. No fallback to the legacy number.
async function reservePendingConversation({ accountId, phoneNumberId, customerPhone }, database = pool) {
  const account = digits(accountId, "Meta WhatsApp account ID");
  const phone = digits(phoneNumberId, "Meta receiving phone ID");
  const customer = customerId(customerPhone);
  const result = await database.query(
    "INSERT INTO whatsapp_sender_conversations (sender_id, customer_wa_id) " +
    "SELECT id, $3 FROM whatsapp_sender_accounts " +
    "WHERE meta_account_id = $1 AND meta_phone_number_id = $2 " +
    "AND state = 'active' " +
    "ON CONFLICT (sender_id, customer_wa_id) DO UPDATE " +
    "SET updated_at = whatsapp_sender_conversations.updated_at RETURNING *",
    [account, phone, customer]
  );
  return result.rows[0] || null;
}

async function findConversationBySender({ accountId, phoneNumberId, customerPhone }, database = pool) {
  const result = await database.query(
    "SELECT sc.*, sa.sender_key, sa.display_name, sa.meta_phone_number_id, " +
    "sa.meta_account_id, sa.state AS sender_state " +
    "FROM whatsapp_sender_conversations sc " +
    "JOIN whatsapp_sender_accounts sa ON sa.id = sc.sender_id " +
    "WHERE sa.meta_account_id = $1 AND sa.meta_phone_number_id = $2 " +
    "AND (sc.customer_wa_id = $3 OR " +
    "EXISTS(SELECT 1 FROM contacts alias_contact " +
    "WHERE alias_contact.id=sc.contact_id AND alias_contact.whatsapp_sender_id=sc.sender_id " +
    "AND (alias_contact.whatsapp_last_customer_address=$3 OR alias_contact.whatsapp_user_id=$3))) " +
    "AND sa.state = 'active'",
    [digits(accountId, "Meta WhatsApp account ID"),
      digits(phoneNumberId, "Meta receiving phone ID"), customerId(customerPhone)]
  );
  return result.rows[0] || null;
}

// Explicitly bind only a matching WhatsApp contact, after the verified
// legacy backfill. UNIQUE(contact_id) refuses cross-sender contact reuse.
async function bindExistingContact(conversationId, existingContactId, database = pool, env = process.env) {
  // Both the contact's sender identity and the conversation binding must
  // change in the SAME database statement, including primary legacy adoption.
  const result = await database.query(
    "WITH eligible AS MATERIALIZED (" +
    "SELECT sc.id AS conversation_id, sc.sender_id, sc.customer_wa_id, c.id AS contact_id " +
    "FROM whatsapp_sender_conversations sc " +
    "JOIN whatsapp_sender_accounts sa ON sa.id=sc.sender_id AND sa.state='active' " +
    "JOIN contacts c ON c.id=$2 AND c.channel='whatsapp' " +
    "WHERE sc.id=$1 AND (sc.contact_id IS NULL OR sc.contact_id=c.id) " +
    "AND (c.whatsapp_number=sc.customer_wa_id OR " +
    "(c.whatsapp_number LIKE '0%' AND '60' || substring(c.whatsapp_number FROM 2)=sc.customer_wa_id)) " +
    "AND (c.whatsapp_sender_id=sc.sender_id OR " +
    "(c.whatsapp_sender_id IS NULL AND sa.meta_phone_number_id=$3 " +
    "AND sa.meta_account_id=$4)) FOR UPDATE OF sc,c" +
    "), adopted AS (" +
    "UPDATE contacts c SET whatsapp_sender_id=e.sender_id, " +
    "whatsapp_number=e.customer_wa_id, updated_at=NOW() FROM eligible e " +
    "WHERE c.id=e.contact_id AND (c.whatsapp_sender_id=e.sender_id " +
    "OR c.whatsapp_sender_id IS NULL) " +
    "RETURNING c.id, c.whatsapp_sender_id" +
    ") UPDATE whatsapp_sender_conversations sc " +
    "SET contact_id=$2,state='bound',updated_at=NOW() " +
    "FROM eligible e JOIN adopted a ON a.id=e.contact_id " +
    "AND a.whatsapp_sender_id=e.sender_id " +
    "WHERE sc.id=e.conversation_id AND sc.sender_id=e.sender_id " +
    "AND (sc.contact_id IS NULL OR sc.contact_id=a.id) RETURNING sc.*",
    [positiveId(conversationId), positiveId(existingContactId),
      String(env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
      String(env.WHATSAPP_WABA_ID || "").trim()]
  );
  return result.rows[0] || null;
}

// Mutation-only Business App echoes may update an EXISTING conversation, but
// must never create, bind or adopt a contact. Both the sender and contact
// ownership are checked in this read-only query.
async function findBoundContactForSender({accountId,phoneNumberId,customerPhone},database=pool) {
  const account=digits(accountId,"Meta WhatsApp account ID");
  const phone=digits(phoneNumberId,"Meta receiving phone ID");
  const customer=customerId(customerPhone);
  const result=await database.query(
    "SELECT c.*, sc.id AS whatsapp_sender_conversation_id, " +
    "sa.sender_key AS whatsapp_sender_key, " +
    "sa.display_name AS whatsapp_sender_display_name, " +
    "sa.meta_phone_number_id AS whatsapp_sender_phone_number_id, " +
    "sa.meta_account_id AS whatsapp_sender_account_id " +
    "FROM whatsapp_sender_conversations sc " +
    "JOIN whatsapp_sender_accounts sa ON sa.id=sc.sender_id AND sa.state='active' " +
    "JOIN contacts c ON c.id=sc.contact_id AND c.channel='whatsapp' " +
    "AND c.whatsapp_sender_id=sc.sender_id AND c.whatsapp_number=sc.customer_wa_id " +
    "WHERE sa.meta_account_id=$1 AND sa.meta_phone_number_id=$2 " +
    "AND (sc.customer_wa_id=$3 OR c.whatsapp_last_customer_address=$3 " +
    "OR c.whatsapp_user_id=$3) AND sc.state='bound' LIMIT 1",
    [account,phone,customer]
  );
  return result.rows[0]||null;
}

// Atomic, sender-qualified contact claim. A customer contacting two business
// numbers owns two contacts and two independent AI/pipeline/opt-out histories.
// Nothing calls this on the legacy webhook until sender routing is verified.
async function claimSenderContact({
  accountId, phoneNumberId, customerPhone, profileName = null,
  customerUserId = null, customerUsername = null,
  preserveLastCustomerAddress = false,
  coexistenceHistoryImport = null,
}, database = pool, env = process.env) {
  const account = digits(accountId, "Meta WhatsApp account ID");
  const phone = digits(phoneNumberId, "Meta receiving phone ID");
  const customer = customerId(customerPhone);
  // Meta-signed user_id is the ONLY secondary alias we trust. Never link by
  // a display username, profile name, or similarity to an ad prefill.
  let userId = normaliseUserId(customerUserId) || (isBsuid(customer) ? customer : null);
  if (isBsuid(customer) && userId !== customer) throw new Error("WhatsApp BSUID identity mismatch.");
  const username = safeUsername(customerUsername);
  const primaryPhone = String(env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  const primaryAccount = String(env.WHATSAPP_WABA_ID || "").trim();
  const isVerifiedPrimary = primaryPhone === phone && primaryAccount === account;
  if (phone === primaryPhone && !isVerifiedPrimary) {
    throw new Error("Primary WhatsApp sender account is not verified.");
  }
  if (typeof database.connect !== "function") {
    throw new Error("Sender-scoped claims require a transaction-capable database.");
  }
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const s = await client.query(
      "SELECT id, sender_key, display_name, meta_phone_number_id, meta_account_id " +
      "FROM whatsapp_sender_accounts WHERE meta_phone_number_id=$1 " +
      "AND meta_account_id=$2 AND state='active' FOR SHARE",
      [phone, account]
    );
    const sender = s.rows[0];
    if (!sender) throw new Error("WhatsApp sender is not authorized or enabled.");
    if (isVerifiedPrimary && String(env.WHATSAPP_PRIMARY_SENDER_KEY || "").trim() &&
        sender.sender_key !== String(env.WHATSAPP_PRIMARY_SENDER_KEY).trim()) {
      throw new Error("Configured primary WhatsApp sender key does not match the registry.");
    }

    // Serialize claims for one sender/customer across workers and webhook retries.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      [phone, userId || customer]
    );
    // The same person may send a phone-visible message today and a BSUID-only
    // message tomorrow. Reuse the authenticated user_id alias, retaining the
    // original contact and conversation key without merging unrelated leads.
    let contact = userId ? (await client.query(
      "SELECT * FROM contacts WHERE channel='whatsapp' " +
      "AND whatsapp_sender_id=$1 AND whatsapp_user_id=$2 FOR UPDATE",
      [sender.id, userId]
    )).rows[0] : null;
    // Signed old BSUID messages may be delivered after a verified rotation.
    // Follow the sender-scoped alias to the SAME contact, but never roll its
    // canonical user ID or most recent send address back to the old value.
    let historicalAlias=false;
    if (!contact && userId) {
      contact = (await client.query(
        "SELECT c.* FROM whatsapp_sender_user_id_aliases alias " +
        "JOIN contacts c ON c.id=alias.contact_id " +
        "AND c.whatsapp_sender_id=alias.sender_id AND c.channel='whatsapp' " +
        "WHERE alias.sender_id=$1 AND alias.previous_user_id=$2 FOR UPDATE OF c",
        [sender.id,userId]
      )).rows[0];
      if (contact) {
        historicalAlias=true;
        userId=contact.whatsapp_user_id;
      }
    }
    if (!contact) contact = (await client.query(
      "SELECT * FROM contacts WHERE channel='whatsapp' " +
      "AND whatsapp_sender_id=$1 AND whatsapp_number=$2 FOR UPDATE",
      [sender.id, customer]
    )).rows[0];
    if (contact && userId && contact.whatsapp_user_id && contact.whatsapp_user_id !== userId)
      throw new Error("WhatsApp customer user ID conflicts with existing contact.");

    if (!contact && isVerifiedPrimary) {
      // Preserve the original Neutro contact ID and historical data,
      // including Malaysian local 01x storage from older portal versions.
      // Never adopt a legacy contact for another business sender.
      const localNumber = /^60(1\d{8,9})$/.test(customer)
        ? "0" + customer.slice(2) : null;
      contact = (await client.query(
        "UPDATE contacts SET whatsapp_sender_id=$3, " +
        "whatsapp_number=$1, updated_at=NOW() " +
        "WHERE id = (SELECT id FROM contacts WHERE channel='whatsapp' " +
        "AND whatsapp_sender_id IS NULL AND whatsapp_number IN ($1,$2) " +
        "ORDER BY CASE WHEN whatsapp_number=$1 THEN 0 ELSE 1 END " +
        "LIMIT 1 FOR UPDATE) RETURNING *",
        [customer, localNumber, sender.id]
      )).rows[0];
    }

    let createdByThisClaim=false;
    if (!contact) {
      contact = (await client.query(
        "INSERT INTO contacts (whatsapp_number, whatsapp_profile_name, whatsapp_sender_id) " +
        "VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING *",
        [customer, typeof profileName === "string" ? profileName.trim() || null : null, sender.id]
      )).rows[0];
      createdByThisClaim=Boolean(contact);
      if (!contact) {
        contact = (await client.query(
          "SELECT * FROM contacts WHERE channel='whatsapp' " +
          "AND whatsapp_sender_id=$1 AND whatsapp_number=$2",
          [sender.id, customer]
        )).rows[0];
      }
    }
    if (!contact) throw new Error("Could not claim sender-scoped contact.");
    // Keep the canonical address stable, and the latest signed customer address
    // separate for outbound delivery. In particular never discard the BSUID
    // when Meta hides the phone and never promote an unverified username.
    contact = (await client.query(
      "UPDATE contacts SET whatsapp_user_id=COALESCE(whatsapp_user_id,$3), " +
      "whatsapp_username=COALESCE($4,whatsapp_username), " +
      "whatsapp_last_customer_address=CASE WHEN $6::boolean " +
      "THEN whatsapp_last_customer_address ELSE $5 END, updated_at=NOW() " +
      "WHERE id=$1 AND whatsapp_sender_id=$2 " +
      "AND ($3::text IS NULL OR whatsapp_user_id IS NULL OR whatsapp_user_id=$3) " +
      "RETURNING *",
      [contact.id,sender.id,userId,username,customer,
        preserveLastCustomerAddress === true || historicalAlias]
    )).rows[0];
    if (!contact) throw new Error("WhatsApp customer identity ownership conflict.");
    // Historical threads always exclude a contact. Contact-only sync marks
    // only NEW records: a later Business App echo must never revoke an
    // already verified first-ad lead. Both use the same atomic claim.
    if (coexistenceHistoryImport==="history" ||
        (coexistenceHistoryImport==="contact_sync" && createdByThisClaim)) {
      contact = (await client.query(
        "UPDATE contacts SET whatsapp_coexistence_imported_at=" +
        "COALESCE(whatsapp_coexistence_imported_at,NOW()) " +
        "WHERE id=$1 AND whatsapp_sender_id=$2 RETURNING *",
        [contact.id,sender.id]
      )).rows[0];
      if (!contact) throw new Error("Coexistence import ownership changed.");
    }


    const bound = (await client.query(
      "INSERT INTO whatsapp_sender_conversations " +
      "(sender_id,customer_wa_id,contact_id,state) VALUES ($1,$2,$3,'bound') " +
      "ON CONFLICT (sender_id,customer_wa_id) DO UPDATE SET " +
      "contact_id=EXCLUDED.contact_id, state='bound', updated_at=NOW() " +
      "WHERE whatsapp_sender_conversations.contact_id IS NULL " +
      "OR whatsapp_sender_conversations.contact_id=EXCLUDED.contact_id " +
      "RETURNING id",
      [sender.id, contact.whatsapp_number, contact.id]
    )).rows[0];
    if (!bound) throw new Error("Sender conversation belongs to a different contact.");

    await client.query("COMMIT");
    return {
      ...contact,
      whatsapp_sender_key: sender.sender_key,
      whatsapp_sender_display_name: sender.display_name,
      whatsapp_sender_phone_number_id: sender.meta_phone_number_id,
      whatsapp_sender_account_id: sender.meta_account_id,
      whatsapp_sender_conversation_id: bound.id,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// A message may belong to exactly one sender conversation. This operation
// never changes a historic message or reassigns an existing sender context.
async function attachMessageContext({ messageId, contactId, conversationId }, database = pool) {
  const result = await database.query(
    "INSERT INTO whatsapp_sender_message_context (message_id, conversation_id) " +
    "SELECT m.id, sc.id FROM messages m " +
    "JOIN whatsapp_sender_conversations sc ON sc.contact_id = m.contact_id " +
    "JOIN whatsapp_sender_accounts sa ON sa.id = sc.sender_id " +
    "WHERE m.id = $1 AND m.contact_id = $2 AND sc.id = $3 " +
    "AND sc.state = 'bound' AND sa.state = 'active' " +
    "ON CONFLICT (message_id) DO NOTHING RETURNING message_id, conversation_id",
    [positiveId(messageId), positiveId(contactId), positiveId(conversationId)]
  );
  if (result.rows[0]) return result.rows[0];
  // Only an identical previous association is safe to treat as a replay.
  const previous = await database.query(
    "SELECT x.message_id, x.conversation_id FROM whatsapp_sender_message_context x " +
    "JOIN messages m ON m.id = x.message_id " +
    "JOIN whatsapp_sender_conversations sc ON sc.id = x.conversation_id " +
    "WHERE x.message_id = $1 AND x.conversation_id = $2 " +
    "AND m.contact_id = $3 AND sc.contact_id = m.contact_id",
    [positiveId(messageId), positiveId(conversationId), positiveId(contactId)]
  );
  return previous.rows[0] || null;
}

async function senderForContact(existingContactId, database = pool) {
  const result = await database.query(
    "SELECT sc.id AS conversation_id, sc.customer_wa_id, sa.sender_key, " +
    "sa.meta_phone_number_id, sa.meta_account_id, sa.display_name, " +
    "sa.state AS sender_state FROM whatsapp_sender_conversations sc " +
    "JOIN whatsapp_sender_accounts sa ON sa.id = sc.sender_id " +
    "WHERE sc.contact_id = $1 AND sc.state = 'bound'",
    [positiveId(existingContactId)]
  );
  return result.rows[0] || null;
}

// This event is not a new customer message. Meta's signed system payload
// proves the previous and replacement BSUID are the same portfolio user.
// Preserve the contact, Inbox history, lead and original conversation key;
// never merge a different contact or take a phone from the message body.
async function rotateSenderUserId({
  accountId, phoneNumberId, previousUserId, newUserId, newPhone = null,
}, database = pool) {
  const account=digits(accountId,"Meta WhatsApp account ID");
  const phone=digits(phoneNumberId,"Meta receiving phone ID");
  const oldUser=normaliseUserId(previousUserId);
  const nextUser=normaliseUserId(newUserId);
  if (!oldUser || !nextUser || oldUser===nextUser ||
      typeof database?.connect!=="function") {
    throw new Error("Invalid signed WhatsApp user identity rotation.");
  }
  const verifiedNewPhone=normalizeCustomerAddress(newPhone);
  const destination=verifiedNewPhone && !isBsuid(verifiedNewPhone)
    ? verifiedNewPhone : nextUser;
  const client=await database.connect();
  try {
    await client.query("BEGIN");
    const sender=(await client.query(
      "SELECT id FROM whatsapp_sender_accounts WHERE meta_account_id=$1 " +
      "AND meta_phone_number_id=$2 AND state='active' FOR SHARE",
      [account,phone]
    )).rows[0];
    if (!sender) throw new Error("WhatsApp rotation has no active verified sender.");
    // The claimant locks its current BSUID; a rotation must lock BOTH IDs
    // in deterministic order so concurrent webhooks cannot each create a
    // contact during the handover or deadlock on reversed rotations.
    for (const identity of [oldUser,nextUser].sort()) {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
        [phone,identity]
      );
    }
    const priorAlias=(await client.query(
      "SELECT contact_id,replacement_user_id FROM whatsapp_sender_user_id_aliases " +
      "WHERE sender_id=$1 AND previous_user_id=$2",
      [sender.id,oldUser]
    )).rows[0];
    if (priorAlias) {
      await client.query("COMMIT");
      return {updated:false,reason:priorAlias.replacement_user_id===nextUser
        ? "already_rotated" : "conflicting_rotation_replay"};
    }
    const matches=await client.query(
      "SELECT c.id FROM contacts c " +
      "JOIN whatsapp_sender_conversations sc ON sc.contact_id=c.id " +
      "AND sc.sender_id=c.whatsapp_sender_id AND sc.state='bound' " +
      "AND sc.customer_wa_id=c.whatsapp_number " +
      "WHERE c.channel='whatsapp' AND c.whatsapp_sender_id=$1 " +
      "AND c.whatsapp_user_id=$2 FOR UPDATE OF c",
      [sender.id,oldUser]
    );
    if (matches.rows.length!==1) {
      // No automatic linking by profile name, old phone or old WAMID.
      // This can be a replay, missing history or a conflicting contact.
      await client.query("COMMIT");
      return {updated:false,reason:"old_identity_not_bound"};
    }
    const owner=matches.rows[0].id;
    const collision=await client.query(
      "SELECT c.id FROM contacts c WHERE c.channel='whatsapp' " +
      "AND c.whatsapp_sender_id=$1 AND c.whatsapp_user_id=$2 AND c.id<>$3 " +
      "UNION ALL SELECT alias.contact_id FROM whatsapp_sender_user_id_aliases alias " +
      "WHERE alias.sender_id=$1 AND alias.previous_user_id=$2 " +
      "AND alias.contact_id<>$3 LIMIT 1",
      [sender.id,nextUser,owner]
    );
    if (collision.rows.length) {
      // Never merge a pre-existing new-ID contact, even when an earlier
      // webhook claimed the new identity before this system event arrived.
      await client.query("COMMIT");
      return {updated:false,reason:"replacement_identity_already_bound"};
    }
    const changed=await client.query(
      "UPDATE contacts SET whatsapp_user_id=$2, " +
      "whatsapp_last_customer_address=$3, updated_at=NOW() " +
      "WHERE id=$1 AND whatsapp_sender_id=$4 AND whatsapp_user_id=$5 " +
      "RETURNING id",
      [owner,nextUser,destination,sender.id,oldUser]
    );
    if (changed.rowCount!==1) throw new Error("WhatsApp identity changed during rotation.");
    const linked=await client.query(
      "INSERT INTO whatsapp_sender_user_id_aliases " +
      "(sender_id,previous_user_id,replacement_user_id,contact_id) " +
      "VALUES ($1,$2,$3,$4) ON CONFLICT (sender_id,previous_user_id) " +
      "DO NOTHING RETURNING contact_id",
      [sender.id,oldUser,nextUser,owner]
    );
    if (linked.rowCount!==1)
      throw new Error("WhatsApp identity alias was modified during rotation.");
    await client.query("COMMIT");
    return {updated:true,contactId:owner};
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally { client.release(); }
}

// Read-only operator context for quarantined rotations. A link is allowed only
// for a unique bound conversation on the same verified sender. Historical
// aliases are exact provider identities, not phone/name similarity. The two
// identities are independently labelled; neither is permission to merge.
async function findRotationReviewContacts({
  accountId, phoneNumberId, previousUserId, newUserId,
}, database = pool) {
  const account = digits(accountId, "Meta WhatsApp account ID");
  const phone = digits(phoneNumberId, "Meta receiving phone ID");
  const previous = normaliseUserId(previousUserId);
  const replacement = normaliseUserId(newUserId);
  if (!previous || !replacement || previous === replacement) return {};
  const result = await database.query({
    text: `WITH identities(role, user_id) AS (
      VALUES ('previous', $3::text), ('replacement', $4::text)
    ), candidates AS (
      SELECT i.role, c.id
      FROM identities i
      JOIN whatsapp_sender_accounts sa ON sa.meta_account_id=$1
        AND sa.meta_phone_number_id=$2 AND sa.state='active'
      JOIN contacts c ON c.whatsapp_sender_id=sa.id AND c.channel='whatsapp'
      JOIN whatsapp_sender_conversations sc ON sc.sender_id=sa.id
        AND sc.contact_id=c.id AND sc.customer_wa_id=c.whatsapp_number
        AND sc.state='bound'
      WHERE c.whatsapp_user_id=i.user_id OR EXISTS (
        SELECT 1 FROM whatsapp_sender_user_id_aliases a
        WHERE a.sender_id=sa.id AND a.contact_id=c.id AND a.previous_user_id=i.user_id
      )
    )
    SELECT role, min(id) AS contact_id FROM candidates
    GROUP BY role HAVING count(DISTINCT id)=1`,
    values: [account, phone, previous, replacement],
    query_timeout: 1500,
  });
  const review = {};
  for (const row of result.rows) {
    if (row.role === "previous" || row.role === "replacement") {
      review[row.role] = positiveId(row.contact_id);
    }
  }
  return review;
}

module.exports = {
  reservePendingConversation,
  claimSenderContact,
  rotateSenderUserId,
  findRotationReviewContacts,
  findConversationBySender,
  findBoundContactForSender,
  bindExistingContact,
  senderForContact,
  attachMessageContext,
};
