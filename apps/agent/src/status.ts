import { platformSetup } from "./chat/platforms";
import type { Env, Platform } from "./types";

/**
 * The secrets without which some route cannot work. `INITIAL_USERS` is left out: it is legitimately empty
 * once users have been registered from chat. The Notion and Google secrets are left out too: without them only
 * those sources cannot be read. The chat platforms' secrets are checked per platform (see {@link agentStatus}).
 */
const REQUIRED_SECRETS = [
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
	/**
	 * Every required secret is set, at least one chat platform has all of its secrets set, and none has only some
	 * of them.
	 */
	ready: boolean;
	/** The chat platforms whose secrets are all set: those the agent talks on. */
	platforms: Platform[];
	/**
	 * The names (never the values) of the secrets that keep the agent from being ready: the required ones that are
	 * unset, and those left unset of a platform that has some of its secrets set.
	 */
	missing_secrets: string[];
}

/**
 * Builds the ingress Agent's {@link AgentStatus} from its environment.
 *
 * @param agent The Agent's instance name.
 */
export function agentStatus(agent: string, env: Env): AgentStatus {
	const missing: string[] = REQUIRED_SECRETS.filter((name) => {
		const value: unknown = env[name];
		return typeof value !== "string" || value.trim() === "";
	});
	const { configured, partial } = platformSetup(env);
	for (const platform of partial) {
		missing.push(...platform.missing);
	}
	return {
		agent,
		ready: missing.length === 0 && configured.length > 0,
		platforms: configured,
		missing_secrets: missing,
	};
}
