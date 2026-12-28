// Keep the login return target limited to a numeric Inbox contact. Never
// accept a caller-controlled return URL or silently replace an invalid ID.
export function parseInboxContactId(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function inboxLoginState(location) {
  if (location?.pathname !== "/inbox") return undefined;
  const params = new URLSearchParams(location.search);
  if (!params.has("contact")) return undefined;
  const id = parseInboxContactId(params.get("contact"));
  return { inboxContact: id === null ? "invalid" : String(id) };
}

export function inboxLoginDestination(state) {
  if (!state || !Object.hasOwn(state, "inboxContact")) return "/";
  const id = parseInboxContactId(state.inboxContact);
  return "/inbox?contact=" + (id === null ? "invalid" : String(id));
}
