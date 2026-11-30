/**
 * The instance name of the single `IngressAgent` (binding `INGRESS`). The Worker entry hands it every webhook, and
 * a thread Agent reaches it by this name to post outside of a webhook, such as a reminder.
 *
 * Kept in its own module so that src/agents/thread.ts can import it without importing src/agents/ingress.ts,
 * which imports the thread Agent.
 */
export const INGRESS_NAME = "default";
