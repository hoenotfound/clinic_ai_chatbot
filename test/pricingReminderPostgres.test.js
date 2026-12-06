const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

if (process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
const { pool } = require("../src/db/db");
const pricingRepo = require("../src/db/pricingReminderRepo");

test("pricing reminder is atomically claimed without advancing regular steps", {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
  const schema = `pricing_reminder_${process.pid}_${Date.now()}`;
  const originalQuery = pool.query;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE contacts (
        id INTEGER PRIMARY KEY, channel TEXT NOT NULL, whatsapp_number TEXT, channel_user_id TEXT,
        needs_attention BOOLEAN NOT NULL DEFAULT false,
        attention_reason TEXT,
        mode TEXT NOT NULL DEFAULT 'ai',
        whatsapp_opt_out_at TIMESTAMPTZ,
        whatsapp_marketing_opt_out_at TIMESTAMPTZ
      );
      CREATE TABLE ai_review_items (contact_id INTEGER, status TEXT, category TEXT, inbound_message_id INTEGER);
      CREATE TABLE pipeline_stages (id INTEGER PRIMARY KEY, stage_type TEXT, system_key TEXT);
      CREATE TABLE leads (
        id SERIAL PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id),
        stage_id INTEGER REFERENCES pipeline_stages(id), treatment_interest TEXT,
        is_closed BOOLEAN NOT NULL DEFAULT false, appointment_status TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE lead_attributions (
        id SERIAL PRIMARY KEY, lead_id INTEGER REFERENCES leads(id),
        ad_name TEXT, meta_ad_id TEXT
      );
      CREATE TABLE meta_ad_insights_daily (
        ad_id TEXT NOT NULL, ad_name TEXT,
        insight_date DATE NOT NULL, updated_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE messages (
        id SERIAL PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id),
        role TEXT NOT NULL, content TEXT NOT NULL, whatsapp_message_id TEXT,
        sent_by_username TEXT, media_url TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        delivery_status TEXT, is_automated_follow_up BOOLEAN NOT NULL DEFAULT false,
        automated_follow_up_for_message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
        automated_follow_up_step INTEGER NOT NULL DEFAULT 1,
        automated_follow_up_target_service TEXT,
        automated_follow_up_targeting_recorded BOOLEAN NOT NULL DEFAULT false,
        automated_follow_up_message_mode TEXT,
        CONSTRAINT messages_automated_follow_up_step_check
          CHECK (automated_follow_up_step BETWEEN 1 AND 3),
        UNIQUE (automated_follow_up_for_message_id, automated_follow_up_step)
      );
      CREATE TABLE outbound_message_evidence (
        message_id INTEGER REFERENCES messages(id), origin TEXT
      );
      CREATE TABLE social_provider_message_ids (
        provider_message_id TEXT PRIMARY KEY,
        message_id INTEGER REFERENCES messages(id),
        contact_id INTEGER REFERENCES contacts(id),
        channel TEXT
      );
      CREATE TABLE follow_up_ai_decisions (
        contact_id INTEGER, trigger_message_id INTEGER, action TEXT, reason TEXT
      );
    `);
    // Exercise the actual additive production migration in this isolated schema.
    await client.query(require("node:fs").readFileSync(require("node:path").join(__dirname,"../src/db/migrations/140_customer_reply_language_preference.sql"),"utf8"));
    // Keep isolated Postgres fixtures aligned with the booking follow-up hold.
    // Real production schema already defines both tables.
    await client.query(`
      CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY, contact_id INTEGER,
        created_at TIMESTAMPTZ DEFAULT now(), appointment_status TEXT
      );
      CREATE TABLE IF NOT EXISTS lead_activities (
        id BIGSERIAL PRIMARY KEY, lead_id INTEGER, metadata JSONB
      );
    `);


    // Verify both production migrations apply to the current schema.
    await client.query(fs.readFileSync(
      path.join(__dirname, "../src/db/migrations/047_conditional_pricing_reminder.sql"),
      "utf8"
    ));
    await client.query(fs.readFileSync(
      path.join(__dirname, "../src/db/migrations/050_pricing_packages_and_provider_acceptance.sql"),
      "utf8"
    ));
    await client.query(fs.readFileSync(
      path.join(__dirname, "../src/db/migrations/051_social_pricing_acceptance.sql"),
      "utf8"
    ));
    await client.query(fs.readFileSync(
      path.join(__dirname, "../src/db/migrations/052_social_messaging_opt_out.sql"),
      "utf8"
    ));
    await client.query(fs.readFileSync(
      path.join(__dirname, "../src/db/migrations/053_pricing_preflight_retry.sql"),
      "utf8"
    ));
    await client.query(fs.readFileSync(
      path.join(__dirname, "../src/db/migrations/067_whatsapp_final_consent_prompt.sql"),
      "utf8"
    ));

    await client.query(`
      INSERT INTO contacts (id,channel,whatsapp_number)
      VALUES (1,'whatsapp','60123456789');
      INSERT INTO leads (contact_id,treatment_interest) VALUES (1,'3D 小颜术');
      INSERT INTO messages (id,contact_id,role,content,created_at)
        VALUES (100,1,'user','3D treatment please',now()-interval '12 hours');
      INSERT INTO messages (id,contact_id,role,content,created_at)
        VALUES (101,1,'assistant','Here are details',now()-interval '11 hours');
      INSERT INTO messages (id,contact_id,role,content,created_at,delivery_status,
        is_automated_follow_up,automated_follow_up_for_message_id,automated_follow_up_step)
        VALUES (102,1,'assistant','First reminder',now()-interval '8 hours',
          'delivered',true,101,1);
      INSERT INTO messages (id,contact_id,role,content,created_at,delivery_status,
        is_automated_follow_up,automated_follow_up_for_message_id,automated_follow_up_step)
        VALUES (103,1,'assistant','Video',now()-interval '5 hours',
          'delivered',true,101,2);
    `);
    pool.query = client.query.bind(client);
    const activatedAt = new Date(Date.now() - 86400000).toISOString();
    const settings = {
      steps: [
        { delayMinutes: 120, timingMode: "after_reply", beforeWindowExpiryMinutes: 120 },
        { delayMinutes: 360, timingMode: "after_reply", beforeWindowExpiryMinutes: 120 },
        { delayMinutes: 1320, timingMode: "before_window_expiry", beforeWindowExpiryMinutes: 120 }
      ],
      quietHours: { enabled: false, start: "00:00", end: "07:00" },
    };
    // Follow-up 2 cannot trigger a price image, even when Meta accepts it.
    await client.query("UPDATE messages SET delivery_status='pending', whatsapp_message_id='wamid.step2' WHERE id=103");
    assert.equal((await pricingRepo.listEligible({ activatedAt, triggerMode: "all", settings })).length,0);

    // A failed final testimonial must not trigger the price graphic.
    await client.query(`INSERT INTO messages
      (id,contact_id,role,content,created_at,delivery_status,
       is_automated_follow_up,automated_follow_up_for_message_id,automated_follow_up_step)
      VALUES (104,1,'assistant','Final testimonial',now()-interval '10 minutes','failed',true,101,3)`);
    assert.equal((await pricingRepo.listEligible({ activatedAt, triggerMode: "all", settings })).length,0);

    // Pending+WAMID means the real third message was accepted by Meta.
    await client.query("UPDATE messages SET delivery_status='pending',whatsapp_message_id='wamid.final',whatsapp_accepted_at=now()-interval '10 minutes' WHERE id=104");
    const candidates = await pricingRepo.listEligible({ activatedAt, triggerMode: "all", settings });
    assert.equal(candidates.length, 1);
    const candidate = candidates[0];
    assert.equal((await pricingRepo.listEligible({activatedAt,triggerMode:"all",contactIds:[candidate.contact_id]})).length,1);
    assert.equal((await pricingRepo.listEligible({activatedAt,triggerMode:"all",contactIds:[]})).length,0);
    assert.equal((await pricingRepo.listEligible({activatedAt,triggerMode:"all",contactIds:[2147483647]})).length,0);

    assert.equal(candidate.third_id,104);
    assert.ok(candidate.third_accepted_at);
    const offer = {
      caption:"Our 3D price is RM488", imageUrl:"https://example.com/promo-images/30", packageName:"3D trial",
      serviceName:"3D 小颜术", identities:["/promo-images/30"],
    };
    // Recheck real timing and Meta acceptance at the atomic claim boundary,
    // not merely at discovery time (callback/worker races are possible).
    await client.query("UPDATE messages SET whatsapp_accepted_at=now()-interval '4 minutes' WHERE id=104");
    assert.equal(await pricingRepo.claim({candidate,offer,activatedAt,triggerMode:"all",settings}),null);
    await client.query("UPDATE messages SET whatsapp_accepted_at=now()-interval '10 minutes',delivery_status='failed',whatsapp_message_id=NULL WHERE id=104");
    assert.equal(await pricingRepo.claim({candidate,offer,activatedAt,triggerMode:"all",settings}),null);
    await client.query("UPDATE messages SET delivery_status='pending',whatsapp_message_id='wamid.final' WHERE id=104");
    const saved = await pricingRepo.claim({ candidate, offer, activatedAt, triggerMode:"all", settings });
    assert.ok(saved);
    assert.equal(saved.content, offer.caption);
    assert.equal(await pricingRepo.isClaimStillEligible({
      messageId:saved.id,contactId:1,anchorId:101,inboundId:100,
      imageIdentities:offer.identities, treatmentInterest:candidate.treatment_interest,
      thirdId:candidate.third_id, recipientId:candidate.whatsapp_number, channel:"whatsapp",
      packageKey:offer.packageName,
    }), true);
    assert.equal(await pricingRepo.claim({candidate,offer,activatedAt,triggerMode:"all",settings}), null);

    // Under the same anchor, a distinct Package B image can be independently
    // claimed and deduplicated without sending A twice.
    const offerB = {
      ...offer, packageName:"Package B",
      caption:"Second package", imageUrl:"https://example.com/promo-images/31",
      identities:["/promo-images/31"],
    };
    const savedB = await pricingRepo.claim({ candidate, offer:offerB, activatedAt, triggerMode:"all", settings });
    assert.ok(savedB);
    const rows=await client.query(
      "SELECT pricing_reminder_package_key,media_url FROM messages WHERE pricing_reminder_anchor_id=101 ORDER BY pricing_reminder_package_key"
    );
    assert.deepEqual(rows.rows.map(r=>r.pricing_reminder_package_key),["3D trial","Package B"]);
    assert.equal(await pricingRepo.claim({candidate,offer:offerB,activatedAt,triggerMode:"all",settings}),null);
    assert.equal(await pricingRepo.isClaimStillEligible({
      messageId:savedB.id,contactId:1,anchorId:101,inboundId:100,
      imageIdentities:offerB.identities,treatmentInterest:candidate.treatment_interest,
      thirdId:candidate.third_id,recipientId:candidate.whatsapp_number, channel:"whatsapp",
      packageKey:offerB.packageName,
    }),true);
    // Two-package pricing cannot report completion after Package A alone.
    await client.query(`UPDATE messages SET delivery_status='pending',
      whatsapp_message_id='wamid.price.a',whatsapp_accepted_at=now()
      WHERE id=$1`,[saved.id]);
    assert.equal(await pricingRepo.markBatchCompleted({
      contactId:1,anchorId:101,expectedPackages:[offer.packageName,offerB.packageName],
    }),false);
    await client.query(`UPDATE messages SET delivery_status='pending',
      whatsapp_message_id='wamid.price.b',whatsapp_accepted_at=now()
      WHERE id=$1`,[savedB.id]);
    assert.equal(await pricingRepo.markBatchCompleted({
      contactId:1,anchorId:101,expectedPackages:[offer.packageName,offerB.packageName],
    }),true);
    assert.equal((await pricingRepo.listEligible({activatedAt,triggerMode:"all",settings})).length,0);
    await client.query("DELETE FROM pricing_reminder_batch_completions WHERE anchor_id=101");
    await client.query("DELETE FROM messages WHERE id=$1",[savedB.id]);

    // Completion tracking must also recognize Messenger/Instagram's own
    // provider acceptance fields without requiring a WhatsApp WAMID timestamp.
    await client.query(`INSERT INTO contacts(id,channel,channel_user_id)
      VALUES(9,'facebook','facebook-user');
      INSERT INTO messages(id,contact_id,role,content) VALUES(901,9,'assistant','Original reply');
      INSERT INTO messages(id,contact_id,role,content,
        is_automated_follow_up,automated_follow_up_step,
        pricing_reminder_anchor_id,pricing_reminder_package_key,
        whatsapp_message_id,social_accepted_at,delivery_status)
      VALUES(902,9,'assistant','Pricing image',true,4,901,'Social offer',
        'facebook:accepted-id',now(),'sent');`);
    assert.equal(await pricingRepo.markBatchCompleted({
      contactId:9,anchorId:901,expectedPackages:["Social offer"],
    }),true);
    assert.equal((await client.query(
      "SELECT accepted_packages FROM pricing_reminder_batch_completions WHERE anchor_id=901"
    )).rows[0].accepted_packages,1);

    const progress = await client.query(
      "SELECT MAX(automated_follow_up_step) AS step FROM messages WHERE automated_follow_up_for_message_id=101"
    );
    assert.equal(progress.rows[0].step, 3);

    await client.query("UPDATE leads SET appointment_status='set' WHERE contact_id=1");
    assert.equal(await pricingRepo.isClaimStillEligible({
      messageId:saved.id,contactId:1,anchorId:101,inboundId:100,
      imageIdentities:offer.identities, treatmentInterest:candidate.treatment_interest,
      thirdId:candidate.third_id, recipientId:candidate.whatsapp_number, channel:"whatsapp",
      packageKey:offer.packageName,
    }), false);

    // Editing the CRM interest while the message is queued must stop sending.
    await client.query("UPDATE leads SET appointment_status='none', treatment_interest='9D 逆龄抗衰' WHERE contact_id=1");
    assert.equal(await pricingRepo.isClaimStillEligible({
      messageId:saved.id, contactId:1, anchorId:101, inboundId:100,
      imageIdentities:offer.identities, treatmentInterest:candidate.treatment_interest,
      thirdId:candidate.third_id, recipientId:candidate.whatsapp_number, channel:"whatsapp",
      packageKey:offer.packageName,
    }), false);

    // Verify the unique decision record and avoid repeated human-review alerts.
    await client.query("DELETE FROM messages WHERE id=$1", [saved.id]);
    await client.query("UPDATE leads SET treatment_interest='3D 小颜术' WHERE contact_id=1");
    // Staff takeover and marketing opt-outs must never become candidates.
    await client.query("UPDATE contacts SET mode='human' WHERE id=1");
    assert.equal((await pricingRepo.listEligible({ activatedAt,triggerMode:"all",settings })).length, 0);
    await client.query("UPDATE contacts SET mode='ai', whatsapp_marketing_opt_out_at=now() WHERE id=1");
    assert.equal((await pricingRepo.listEligible({ activatedAt,triggerMode:"all",settings })).length, 0);
    await client.query("UPDATE contacts SET whatsapp_marketing_opt_out_at=NULL WHERE id=1");

    const reviewDecision = await pricingRepo.recordDecision({
      candidate, reason:"delivery_review",
    });
    assert.ok(reviewDecision);
    assert.equal(await pricingRepo.recordDecision({
      candidate, reason:"delivery_review",
    }), null);
    assert.equal(await pricingRepo.claim({
      candidate,offer,activatedAt,triggerMode:"all",settings,
    }), null);
    await client.query("DELETE FROM pricing_reminder_decisions WHERE anchor_id=101");

    // A testimonial sent too late cannot fit five minutes before expiry.
    await client.query(`
      UPDATE messages SET created_at=now()-interval '23 hours 47 minutes' WHERE id=100;
      UPDATE messages SET created_at=now()-interval '23 hours 45 minutes' WHERE id=101;
      UPDATE messages SET whatsapp_accepted_at=now()-interval '1 minute' WHERE id=104;
    `);
    const crowdedCandidates = await pricingRepo.listEligible({
      activatedAt,triggerMode:"all",settings,
    });
    // Recently expired pricing remains discoverable for a one-time
    // insufficient_window analytics decision; it must never reach Meta.
    assert.equal(crowdedCandidates.length,1);
    assert.ok(new Date(crowdedCandidates[0].due_at).getTime() >
      new Date(crowdedCandidates[0].inbound_at).getTime() + 23*3600000 + 50*60000);

    // A transient pre-provider failure permits a bounded, durable retry and
    // must never create a duplicate pricing message for the same package.
    const retryOnce=await pricingRepo.notePreflightFailure({
      contactId:1,anchorId:101,packageKey:"3D trial",reason:"policy_state_unavailable",
    });
    assert.equal(retryOnce.attempts,1);
    const retryRow=await client.query(
      "SELECT attempts,retry_after FROM pricing_reminder_preflight_retries WHERE anchor_id=101");
    assert.equal(retryRow.rows[0].attempts,1);
    const retryTwice=await pricingRepo.notePreflightFailure({
      contactId:1,anchorId:101,packageKey:"3D trial",reason:"pre_send_verification",
    });
    assert.equal(retryTwice.attempts,2);
    const retryLast=await pricingRepo.notePreflightFailure({
      contactId:1,anchorId:101,packageKey:"3D trial",reason:"pre_send_verification",
    });
    assert.equal(retryLast.attempts,3);
    const retryCapped=await pricingRepo.notePreflightFailure({
      contactId:1,anchorId:101,packageKey:"3D trial",reason:"pre_send_verification",
    });
    assert.equal(retryCapped.attempts,3);
    assert.equal(await pricingRepo.claim({
      candidate,offer,activatedAt,triggerMode:"all",
    }),null,"Three unverified attempts must not bypass the retry cap");

    // The pricing reminder must not keep the original message undeletable.
    await client.query("DELETE FROM messages WHERE id=101");
    const rowsAfterDelete = await client.query(
      "SELECT id FROM messages WHERE id=$1 OR pricing_reminder_anchor_id=$1", [101]
    );
    assert.equal(rowsAfterDelete.rowCount, 0);

    // Social final follow-ups become eligible only after a confirmed Meta
    // receipt. A placeholder or a WhatsApp receipt alone must not qualify.
    await client.query(`
      INSERT INTO contacts(id,channel,channel_user_id) VALUES
        (2,'facebook','fb-customer'),(3,'instagram','ig-customer');
      INSERT INTO leads(contact_id,treatment_interest) VALUES
        (2,'3D 小颜术'),(3,'3D 小颜术');
      INSERT INTO messages(id,contact_id,role,content,created_at)
        VALUES (200,2,'user','3D?',now()-interval '12 hours'),
               (300,3,'user','3D?',now()-interval '12 hours');
      INSERT INTO messages(id,contact_id,role,content,created_at)
        VALUES (201,2,'assistant','Details',now()-interval '11 hours'),
               (301,3,'assistant','Details',now()-interval '11 hours');
      INSERT INTO messages(id,contact_id,role,content,created_at,delivery_status,
        whatsapp_message_id,social_accepted_at,is_automated_follow_up,
        automated_follow_up_for_message_id,automated_follow_up_step)
        VALUES (202,2,'assistant','Final',now()-interval '12 minutes','sent',
                  'facebook:mid.202',now()-interval '8 minutes',true,201,3),
               (302,3,'assistant','Final',now()-interval '12 minutes','sent',
                  'instagram:mid.302',now()-interval '8 minutes',true,301,3);
    `);
    // Legacy social replies have NULL status, but the Send API left two
    // distinct caption/image receipts. The candidate SQL must expose both.
    await client.query(`
      INSERT INTO messages(id,contact_id,role,content,created_at,media_url,
        whatsapp_message_id,social_accepted_at)
      VALUES (203,2,'assistant','RM388',now()-interval '48 hours',
                'https://old.example/promo-images/30','facebook:mid.image.203',
                now()-interval '48 hours'),
             (204,2,'assistant','RM288',now()-interval '48 hours',
                'https://old.example/promo-images/31','facebook:mid.caption.204',
                now()-interval '48 hours');
      INSERT INTO social_provider_message_ids(provider_message_id,message_id,contact_id,channel)
      VALUES ('facebook:mid.caption.203',203,2,'facebook'),
             ('facebook:mid.image.203',203,2,'facebook'),
             ('facebook:mid.caption.204',204,2,'facebook');
    `);
    assert.equal((await pricingRepo.listEligible({activatedAt,triggerMode:"all"})).length,0,
      "Existing clinics must not gain social pricing candidates without opt-in");
    for (const [contactId, channel, recipientId, anchorId, inboundId, finalId] of [
      [2,'facebook','fb-customer',201,200,202],
      [3,'instagram','ig-customer',301,300,302],
    ]) {
      const candidates = await pricingRepo.listEligible({ activatedAt, socialActivatedAt:activatedAt, triggerMode:"all", channels:["whatsapp","facebook","instagram"] });
      const social = candidates.find(c => c.contact_id === contactId);
      assert.ok(social, `Expected ${channel} reminder candidate`);
      assert.equal(social.channel, channel);
      assert.equal(social.channel_user_id, recipientId);
      if (channel === "facebook") {
        const complete = social.sent_media.find(m => m.media_url.endsWith("/30"));
        const partial = social.sent_media.find(m => m.media_url.endsWith("/31"));
        assert.equal(complete.social_provider_id_count, 2);
        assert.equal(complete.social_final_id_recorded, true);
        assert.ok(complete.social_accepted_at);
        assert.equal(partial.social_provider_id_count, 1);
        assert.equal(partial.social_final_id_recorded, true);
      }
      const socialOffer = {
        caption:"Our 3D price",imageUrl:`https://example.com/social/${channel}`,
        packageName:"3D trial",serviceName:"3D 小颜术",
        identities:[`/social/${channel}`],
      };
      await client.query("UPDATE messages SET social_accepted_at=now()-interval '4 minutes' WHERE id=$1",[finalId]);
      assert.equal(await pricingRepo.claim({ candidate:social, offer:socialOffer,
        activatedAt,triggerMode:"all" }),null);
      await client.query("UPDATE messages SET social_accepted_at=now()-interval '8 minutes' WHERE id=$1",[finalId]);
      const savedSocial = await pricingRepo.claim({ candidate:social, offer:socialOffer,
        activatedAt,triggerMode:"all" });
      assert.ok(savedSocial);
      assert.equal(await pricingRepo.isClaimStillEligible({
        messageId:savedSocial.id,contactId,anchorId,inboundId,
        imageIdentities:socialOffer.identities,treatmentInterest:"3D 小颜术",
        thirdId:finalId,recipientId,channel,packageKey:"3D trial",
      }),true);
      await client.query("UPDATE contacts SET mode='human' WHERE id=$1",[contactId]);
      assert.equal(await pricingRepo.isClaimStillEligible({
        messageId:savedSocial.id,contactId,anchorId,inboundId,
        imageIdentities:socialOffer.identities,treatmentInterest:"3D 小颜术",
        thirdId:finalId,recipientId,channel,packageKey:"3D trial",
      }),false);
      await client.query("UPDATE contacts SET mode='ai' WHERE id=$1",[contactId]);
    }
    // Enabling social pricing later must not reset WhatsApp's cohort cutoff.
    await client.query(`
      INSERT INTO contacts(id,channel,whatsapp_number) VALUES
        (4,'whatsapp','60120000004');
      INSERT INTO leads(contact_id,treatment_interest) VALUES (4,'3D 小颜术');
      INSERT INTO messages(id,contact_id,role,content,created_at)
        VALUES (400,4,'user','Tell me about 3D',now()-interval '12 hours'),
               (401,4,'assistant','Details',now()-interval '11 hours');
      INSERT INTO messages(id,contact_id,role,content,created_at,delivery_status,
          whatsapp_message_id,whatsapp_accepted_at,is_automated_follow_up,
          automated_follow_up_for_message_id,automated_follow_up_step)
        VALUES (402,4,'assistant','Follow-up 3',now()-interval '9 minutes','pending',
          'wamid.final.4',now()-interval '8 minutes',true,401,3);
    `);
    // Attribution may be missing its ad_name while a synced Meta Ads Insights
    // row has the actual ad name. Prefer the newest available insight.
    const leadFour=await client.query(
      "SELECT id FROM leads WHERE contact_id=4 ORDER BY id DESC LIMIT 1"
    );
    const leadFourId=leadFour.rows[0].id;
    await client.query(
      "INSERT INTO lead_attributions(lead_id, meta_ad_id, ad_name) VALUES ($1,$2,$3)",
      [leadFourId,"meta-ad-4",""]
    );
    await client.query(`
      INSERT INTO meta_ad_insights_daily(ad_id, ad_name, insight_date)
      VALUES ('meta-ad-4', 'Old 9D Campaign', CURRENT_DATE - 2),
             ('meta-ad-4', '3D 小颜术 Pricing Promo', CURRENT_DATE - 1)
    `);
    const foundViaInsights=await pricingRepo.listEligible({
      activatedAt,triggerMode:"all",
    });
    assert.equal(foundViaInsights.find(c=>c.contact_id===4)?.ad_name,
      "3D 小颜术 Pricing Promo",
      "Pricing treatment attribution must fall back to newest matching Meta ad insight");
    await client.query(
      "UPDATE lead_attributions SET ad_name='3D 小颜术 Direct Ad' WHERE lead_id=$1",
      [leadFourId]
    );
    const foundDirectAd=await pricingRepo.listEligible({
      activatedAt,triggerMode:"all",
    });
    assert.equal(foundDirectAd.find(c=>c.contact_id===4)?.ad_name,
      "3D 小颜术 Direct Ad",
      "The attribution ad name takes precedence over a synced fallback");
    await client.query(
      "UPDATE lead_attributions SET ad_name=NULL WHERE lead_id=$1", [leadFourId]
    );

    const socialFreshAt=new Date(Date.now()-6*3600000).toISOString();
    const socialCutoffCandidates=await pricingRepo.listEligible({
      activatedAt,socialActivatedAt:socialFreshAt,triggerMode:"all",
      channels:["whatsapp","facebook","instagram"],
    });
    assert.ok(!socialCutoffCandidates.some(c=>c.contact_id===2),
      "Social anchor older than opt-in must be excluded");
    assert.ok(socialCutoffCandidates.some(c=>c.contact_id===4),
      "A WhatsApp reminder must retain the original pricing cohort cutoff");
    await client.query("UPDATE messages SET social_accepted_at=NULL WHERE id=302");
    const socialCandidates=await pricingRepo.listEligible({activatedAt,socialActivatedAt:activatedAt,triggerMode:"all",channels:["whatsapp","facebook","instagram"]});
    assert.ok(!socialCandidates.some(c=>c.contact_id===3));
    assert.ok(socialCandidates.some(c=>c.contact_id===2));

  } finally {
    pool.query = originalQuery;
    await client.query("SET search_path TO public").catch(() => {});
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end();
  }
});
