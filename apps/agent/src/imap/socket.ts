import { connect } from "cloudflare:sockets";
import type { ImapConnect } from "./client";

/**
 * Opens the TLS connection of an IMAP session with the Workers runtime's `connect`. Kept apart from ./client.ts, as
 * `cloudflare:sockets` only loads in the Workers runtime and the client's tests pass a fake server.
 */
export const workersImapConnect: ImapConnect = (address, options) =>
	connect(address, options);
