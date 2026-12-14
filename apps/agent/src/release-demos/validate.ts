import { type SchemaFiles, schemaErrors } from "../planner/validate";
import agentUsageSchema from "./schemas/agent-usage.schema.json";
import releaseDemoScriptSchema from "./schemas/release-demo-script.schema.json";
import releaseDemoWebhookSchema from "./schemas/release-demo-webhook.schema.json";
import type { ReleaseDemoWebhook } from "./types";

// $ref in the copied schemas names a sibling file, as in omni-stove/.github's schemas/.
const SCHEMAS_BY_FILE: SchemaFiles = {
	"agent-usage.schema.json": agentUsageSchema,
	"release-demo-script.schema.json": releaseDemoScriptSchema,
	"release-demo-webhook.schema.json": releaseDemoWebhookSchema,
};

/**
 * Narrows a parsed webhook body to {@link ReleaseDemoWebhook} by checking it against
 * release-demo-webhook.schema.json.
 *
 * @returns The body, or the violations (see `schemaErrors`) when it does not match.
 */
export function parseReleaseDemoWebhook(
	value: unknown,
): { ok: true; webhook: ReleaseDemoWebhook } | { ok: false; errors: string[] } {
	const errors = schemaErrors(releaseDemoWebhookSchema, value, SCHEMAS_BY_FILE);
	return errors.length === 0
		? { ok: true, webhook: value as ReleaseDemoWebhook }
		: { ok: false, errors };
}
