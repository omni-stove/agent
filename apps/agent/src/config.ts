import channels from "../config/channels.json";
import type { ChannelsFile } from "./types";

/**
 * The repo ↔ channel bindings from apps/agent/config/channels.json, bundled into the Worker.
 *
 * The agent changes the file by opening a pull request, so a new binding takes effect after merge and deploy.
 */
export const channelsConfig: ChannelsFile = channels;
