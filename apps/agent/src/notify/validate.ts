import { schemaErrors } from "../planner/validate";
import notifySchema from "./schemas/agent-notify.schema.json";
import type { AgentNotify } from "./types";

/**
 * Narrows a parsed notification body to {@link AgentNotify} by checking it against agent-notify.schema.json.
 *
 * @returns The body, or the violations (see {@link schemaErrors}) when it does not match.
 */
export function parseAgentNotify(
	value: unknown,
): { ok: true; notification: AgentNotify } | { ok: false; errors: string[] } {
	const errors = schemaErrors(notifySchema, value);
	return errors.length === 0
		? { ok: true, notification: value as AgentNotify }
		: { ok: false, errors };
}
