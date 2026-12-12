/** Read access can be previewed independently of real outbound group traffic. */
export function isGroupInboxEnabled() {
  return process.env.GROUP_INBOX_ENABLED === "true" || process.env.GROUP_MESSAGING_ENABLED === "true";
}
