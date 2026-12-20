const usersRepo = require("../db/usersRepo");
const {
  CONVERSATION_ACCESS,
  canAccessContact,
  canAccessLead,
  filterLeadsForUser,
  filterRowsByAccessibleContacts,
  getAccessibleContactIds,
  getAccessibleLeadIds,
} = require("../utils/accessControl");
const { effectivePermissions, hasCapability } = require("../utils/permissions");

function forbidden(res, message = "You don't have permission to do that.") {
  return res.status(403).json({ error: message });
}

function hasAnyLeadView(user) {
  return hasCapability(user, "view_all_leads") || hasCapability(user, "view_assigned_leads");
}

function segments(req) {
  return String(req.path || "")
    .split("/")
    .filter(Boolean);
}

function positiveId(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function wrapJson(res, transform) {
  const originalJson = res.json.bind(res);
  res.json = (body) => originalJson(transform(body));
}

async function enforceConversationsPolicy(req, res, user) {
  const parts = segments(req);
  if (parts.length === 0) {
    if (req.method !== "GET" || !hasAnyLeadView(user)) return forbidden(res);
    if (!hasCapability(user, "view_all_leads")) {
      const accessibleIds = await getAccessibleContactIds(user);
      wrapJson(res, (body) =>
        Array.isArray(body)
          ? filterRowsByAccessibleContacts(body, accessibleIds, "contact_id")
          : body
      );
    }
    return true;
  }

  if (parts[0] === "events") {
    if (!hasAnyLeadView(user)) return forbidden(res);
    req.user.realtimeAccess = {
      contactIds: await getAccessibleContactIds(user),
      leadIds: await getAccessibleLeadIds(user),
    };
    return true;
  }

  const contactId = positiveId(parts[0]);
  if (!contactId) return forbidden(res);
  if (!(await canAccessContact(user, contactId))) {
    return forbidden(res, "This conversation isn't assigned to you.");
  }
  // Only the display-only free-window endpoint may reuse this exact,
  // fresh authorization. All send routes retain their own checks.
  if (req.method === "GET" && parts.length === 2 &&
      parts[1] === "whatsapp-template-free-window") {
    req[CONVERSATION_ACCESS] = { user, contactId };
  }

  const action = parts[1] || "";
  const subAction = parts[2] || "";
  const fourth = parts[3] || "";

  const isScheduledMessageWrite =
    action === "scheduled-messages" &&
    ["POST", "PATCH", "DELETE"].includes(req.method);

  const isSend =
    (req.method === "POST" &&
      (
        (action === "messages" && parts.length === 2) ||
        action === "media" ||
        action === "voice" ||
        action === "whatsapp-opt-in" ||
        (action === "whatsapp-templates" && subAction === "send") ||
        (action === "messages" && ["retry", "forward"].includes(fourth))
      )) ||
    isScheduledMessageWrite;

  if (isSend && !hasCapability(user, "reply_to_assigned_leads")) {
    return forbidden(res, "Replying to leads is disabled for this account.");
  }

  if (req.method === "POST" && action === "enable-secondary-ai" &&
      !hasCapability(user, "manage_tools")) {
    return forbidden(res, "Managing AI approval is disabled for this account.");
  }

  const isConversationManagement =
    (req.method === "POST" && ["takeover", "return-to-ai", "enable-secondary-ai"].includes(action)) ||
    (req.method === "PATCH" && (
      ["attention", "follow-up"].includes(action) ||
      (action === "reviews" && positiveId(subAction) != null && fourth === "resolve" && parts.length === 4)
    )) ||
    (
      action === "scheduled-messages" &&
      ["PATCH", "DELETE"].includes(req.method)
    );

  if (isConversationManagement && !hasCapability(user, "manage_assigned_leads")) {
    return forbidden(res, "Managing assigned leads is disabled for this account.");
  }

  // Read-state is deliberately view-level metadata. Inbox marks an assigned
  // conversation read when it is opened, so a view-only user must be able to
  // acknowledge that state without gaining permission to edit the lead itself.
  // POST /messages/delivery-statuses is also a read-style request.
  void subAction;
  return true;
}

async function enforceContactsPolicy(req, res, user) {
  const parts = segments(req);

  // The paged directory has its own server-side contact scope checks.
  // Treat this as a list route, not a numeric contact ID.
  if (parts[0] === "paged") {
    if (parts.length !== 1 || req.method !== "GET" || !hasAnyLeadView(user)) {
      return forbidden(res);
    }
    return true;
  }

  if (parts[0] === "export") {
    if (req.method !== "GET") return forbidden(res);
    if (!hasCapability(user, "export_customer_data")) {
      return forbidden(res, "Exporting customer data is disabled for this account.");
    }
    if (!hasAnyLeadView(user)) {
      return forbidden(res, "Lead access is disabled for this account.");
    }
    return true;
  }

  if (parts.length === 0) {
    if (req.method === "GET") {
      if (!hasAnyLeadView(user)) return forbidden(res);
      if (!hasCapability(user, "view_all_leads")) {
        const accessibleIds = await getAccessibleContactIds(user);
        wrapJson(res, (body) =>
          Array.isArray(body)
            ? filterRowsByAccessibleContacts(body, accessibleIds, "id")
            : body
        );
      }
      return true;
    }
    if (req.method === "POST") {
      if (!hasCapability(user, "create_leads")) {
        return forbidden(res, "Creating contacts and leads is disabled for this account.");
      }
      return true;
    }
    return forbidden(res);
  }

  const contactId = positiveId(parts[0]);
  if (!contactId || !(await canAccessContact(user, contactId))) {
    return forbidden(res, "This contact isn't assigned to you.");
  }

  if (req.method === "DELETE" && parts.length === 1) {
    if (!hasCapability(user, "delete_customer_data")) {
      return forbidden(res, "Deleting customer data is disabled for this account.");
    }
    return true;
  }

  const isWrite = req.method !== "GET" && req.method !== "HEAD";
  if (isWrite && !hasCapability(user, "manage_assigned_leads")) {
    return forbidden(res, "Managing assigned leads is disabled for this account.");
  }
  return true;
}

async function enforcePipelinePolicy(req, res, user) {
  const parts = segments(req);
  if (parts.length === 0) {
    if (req.method !== "GET" || !hasAnyLeadView(user)) return forbidden(res);
    if (!hasCapability(user, "view_all_leads")) {
      wrapJson(res, (body) => {
        if (!body || !Array.isArray(body.leads)) return body;
        const leads = filterLeadsForUser(body.leads, user);
        const stageCounts = new Map();
        for (const lead of leads) {
          stageCounts.set(lead.stage_id, (stageCounts.get(lead.stage_id) || 0) + 1);
        }
        return {
          ...body,
          leads,
          stages: Array.isArray(body.stages)
            ? body.stages.map((stage) => ({
                ...stage,
                lead_count: stageCounts.get(stage.id) || 0,
              }))
            : body.stages,
          owners: hasCapability(user, "manage_lead_assignment")
            ? body.owners
            : [user.username],
        };
      });
    }
    return true;
  }

  if (parts[0] === "configured-branches") {
    if (!hasAnyLeadView(user)) {
      return forbidden(res, "Pipeline access is disabled for this account.");
    }
    return true;
  }

  if (parts[0] === "analytics") {
    if (!hasCapability(user, "view_analytics")) {
      return forbidden(res, "Analytics access is disabled for this account.");
    }
    return true;
  }

  if (parts[0] === "stages") {
    if (!hasCapability(user, "manage_pipeline_stages")) {
      return forbidden(res, "Pipeline stage management is disabled for this account.");
    }
    return true;
  }

  if (parts[0] !== "leads") return true;

  if (parts.length === 1 && req.method === "POST") {
    if (!hasCapability(user, "create_leads")) {
      return forbidden(res, "Creating contacts and leads is disabled for this account.");
    }
    if (!hasCapability(user, "manage_lead_assignment")) {
      req.body = { ...(req.body || {}), ownerUsername: user.username };
    }
    return true;
  }

  const leadId = positiveId(parts[1]);
  if (!leadId || !(await canAccessLead(user, leadId))) {
    return forbidden(res, "This lead isn't assigned to you.");
  }

  if (req.method === "GET") return true;

  if (!hasCapability(user, "manage_assigned_leads")) {
    return forbidden(res, "Managing assigned leads is disabled for this account.");
  }

  if (
    req.method === "PATCH" &&
    Object.prototype.hasOwnProperty.call(req.body || {}, "ownerUsername") &&
    !hasCapability(user, "manage_lead_assignment")
  ) {
    return forbidden(res, "Lead assignment is disabled for this account.");
  }
  return true;
}

function enforceConfigPolicy(req, res, user) {
  const parts = segments(req);
  const canSettings = hasCapability(user, "manage_settings");
  const canTools = hasCapability(user, "manage_tools");
  const canAssign = hasCapability(user, "manage_lead_assignment");

  if (parts.length === 0 && req.method === "GET") {
    if (!canSettings && !canTools) return forbidden(res);
    if (!canSettings && canTools) {
      wrapJson(res, (body) => ({
        automatedFollowUp: body?.automatedFollowUp,
        leadScoring: body?.leadScoring,
        leadDistribution: body?.leadDistribution,
      }));
    }
    return true;
  }

  if (parts.length === 0 && req.method === "PATCH") {
    const keys = Object.keys(req.body || {});
    const changesLeadDistribution = keys.includes("leadDistribution");
    if (changesLeadDistribution && (!canTools || !canAssign)) {
      return forbidden(
        res,
        "Changing lead distribution requires both Manage automation tools and Assign leads permissions."
      );
    }

    const toolOnly = keys.length > 0 && keys.every((key) =>
      ["automatedFollowUp", "leadScoring", "leadDistribution"].includes(key)
    );
    if (toolOnly && canTools) return true;
    if (canSettings) return true;
    return forbidden(res);
  }

  if (parts[0] === "automated-follow-up") {
    if (parts[1] === "secondary-inbox-review") {
      return ["GET","POST"].includes(req.method) && user.role === "admin" &&
        canTools && canSettings && hasCapability(user,"view_all_leads") &&
        hasCapability(user,"reply_to_assigned_leads")
        ? true : forbidden(res,"Secondary billing review requires an administrator with Settings, Tools, View all leads and Reply permissions.");
    }
    if (parts[1] === "free-only-reconcile") {
      return req.method === "POST" && user.role === "admin" && canTools && canSettings
        ? true : forbidden(res, "Billing reconciliation requires an administrator with Manage settings and Manage tools.");
    }
    if (parts[1] === "free-entry-status" && !hasCapability(user, "view_all_leads")) {
      return forbidden(res, "Viewing cross-contact extended follow-up diagnostics requires View all leads.");
    }
    return canTools ? true : forbidden(res, "Automation tools are disabled for this account.");
  }

  if (parts[0] === "lead-distribution") {
    if (!canTools) {
      return forbidden(res, "Automation tools are disabled for this account.");
    }
    if (req.method !== "GET" && !canAssign) {
      return forbidden(
        res,
        "Changing lead distribution requires the Assign leads permission."
      );
    }
    return true;
  }

  return canSettings ? true : forbidden(res, "Business settings are disabled for this account.");
}

async function enforceRoutePolicy(req, res, user) {
  if (req.baseUrl === "/api/conversations") {
    return enforceConversationsPolicy(req, res, user);
  }
  if (req.baseUrl === "/api/contacts") {
    return enforceContactsPolicy(req, res, user);
  }
  if (req.baseUrl === "/api/pipeline") {
    return enforcePipelinePolicy(req, res, user);
  }
  if (req.baseUrl === "/api/config") {
    return enforceConfigPolicy(req, res, user);
  }
  return true;
}

async function requireAuth(req, res, next) {
  if (!req.session?.userId) {
    return res.status(401).json({ error: "Not logged in." });
  }

  try {
    const user = await usersRepo.getUserById(req.session.userId);
    if (!user || user.is_active === false) {
      req.session = null;
      return res.status(401).json({ error: "This account is no longer active." });
    }

    const userAuthVersion = Number(user.auth_version) || 0;
    const sessionAuthVersion = req.session.authVersion;
    const hasSessionVersion = sessionAuthVersion !== undefined && sessionAuthVersion !== null;
    if (
      (hasSessionVersion && Number(sessionAuthVersion) !== userAuthVersion) ||
      (!hasSessionVersion && userAuthVersion > 0)
    ) {
      req.session = null;
      return res.status(401).json({
        error: "Your password was changed. Please log in again.",
      });
    }

    req.session.username = user.username;
    req.user = {
      ...user,
      permissions: effectivePermissions(user),
    };

    const allowed = await enforceRoutePolicy(req, res, req.user);
    if (allowed !== true) return;
    next();
  } catch (err) {
    console.error("Authorization check failed:", err);
    return res.status(500).json({ error: "Something went wrong checking account access." });
  }
}

function requireCapability(capability) {
  return (req, res, next) => {
    if (!req.user || !hasCapability(req.user, capability)) {
      return forbidden(res);
    }
    next();
  };
}

module.exports = { requireAuth, requireCapability };
