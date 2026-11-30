import type { Env, Platform } from "./types";
import { PLATFORMS } from "./users/registry";

/**
 * The secrets without which some route cannot work. `INITIAL_USERS` is left out: it is legitimately empty
 * once users have been registered from chat. The Notion and Google secrets are left out too: without them only
 * those sources cannot be read.
 */
const REQUIRED_SECRETS = [
	"SLACK_BOT_TOKEN",
	"SLACK_SIGNING_SECRET",
	"ANTHROPIC_API_KEY",
	"AGENT_GH_APP_ID",
	"AGENT_GH_APP_PRIVATE_KEY",
	"AGENT_API_TOKEN",
	"AGENT_WEBHOOK_SECRET",
	"GITHUB_WEBHOOK_SECRET",
] as const satisfies readonly (keyof Env)[];

/** What `GET /` returns: whether the agent can take requests. */
export interface AgentStatus {
	/** The ingress Agent's instance name. */
	agent: string;
	/** Every required secret is set. */
	ready: boolean;
	platforms: Platform[];
	/** The names (never the values) of the required secrets that are unset. */
	missing_secrets: string[];
}

/**
 * Builds the ingress Agent's {@link AgentStatus} from its environment.
 *
 * @param agent The Agent's instance name.
 */
export function agentStatus(agent: string, env: Env): AgentStatus {
	const missing = REQUIRED_SECRETS.filter((name) => {
		const value: unknown = env[name];
		return typeof value !== "string" || value.trim() === "";
	});
	return {
		agent,
		ready: missing.length === 0,
		platforms: [...PLATFORMS],
		missing_secrets: missing,
	};
}
