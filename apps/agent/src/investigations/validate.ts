import { type SchemaFiles, schemaErrors } from "../planner/validate";
import agentUsageSchema from "./schemas/agent-usage.schema.json";
import investigatorResultSchema from "./schemas/investigator-result.schema.json";
import investigatorWebhookSchema from "./schemas/investigator-webhook.schema.json";
import type { InvestigatorWebhook } from "./types";

// $ref in the copied schemas names a sibling file, as in omni-stove/.github's schemas/.
const SCHEMAS_BY_FILE: SchemaFiles = {
	"agent-usage.schema.json": agentUsageSchema,
	"investigator-result.schema.json": investigatorResultSchema,
	"investigator-webhook.schema.json": investigatorWebhookSchema,
};

/**
 * Narrows a parsed webhook body to {@link InvestigatorWebhook} by checking it against
 * investigator-webhook.schema.json.
 *
 * @returns The body, or the violations (see `schemaErrors`) when it does not match.
 */
export function parseInvestigatorWebhook(
	value: unknown,
):
	| { ok: true; webhook: InvestigatorWebhook }
	| { ok: false; errors: string[] } {
	const errors = schemaErrors(
		investigatorWebhookSchema,
		value,
		SCHEMAS_BY_FILE,
	);
	return errors.length === 0
		? { ok: true, webhook: value as InvestigatorWebhook }
		: { ok: false, errors };
}
