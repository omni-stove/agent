import { Agent } from "agents";
import type { Env } from "../types";

/**
 * The single Agent (instance name `default`, binding `INGRESS`) that receives chat webhooks.
 *
 * It will own the Chat SDK `Chat` instance, keep Chat SDK state in `ChatSdkStateAgent` sub-agents, and hand
 * each thread to a `ThreadAgent` sub-agent. Nothing is routed to it yet; it exists so that the binding and its
 * SQLite migration are in place.
 */
export class IngressAgent extends Agent<Env> {}
