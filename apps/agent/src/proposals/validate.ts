import { type SchemaFiles, schemaErrors } from "../planner/validate";
import agentUsageSchema from "./schemas/agent-usage.schema.json";
import proposerResultSchema from "./schemas/proposer-result.schema.json";
import proposerWebhookSchema from "./schemas/proposer-webhook.schema.json";
import type { ProposerWebhook } from "./types";

// $ref in the copied schemas names a sibling file, as in omni-stove/.github's schemas/.
const SCHEMAS_BY_FILE: SchemaFiles = {
	"agent-usage.schema.json": agentUsageSchema,
	"proposer-result.schema.json": proposerResultSchema,
	"proposer-webhook.schema.json": proposerWebhookSchema,
};

/**
 * Narrows a parsed webhook body to {@link ProposerWebhook} by checking it against proposer-webhook.schema.json.
 *
 * @returns The body, or the violations (see `schemaErrors`) when it does not match.
 */
export function parseProposerWebhook(
	value: unknown,
): { ok: true; webhook: ProposerWebhook } | { ok: false; errors: string[] } {
	const errors = schemaErrors(proposerWebhookSchema, value, SCHEMAS_BY_FILE);
	return errors.length === 0
		? { ok: true, webhook: value as ProposerWebhook }
		: { ok: false, errors };
}
