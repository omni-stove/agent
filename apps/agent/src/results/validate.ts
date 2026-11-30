import { schemaErrors } from "../planner/validate";
import type { ResultKind, WorkflowResultEnvelope } from "../types";
import ciGateSchema from "./schemas/ci-gate-result.schema.json";
import issueWorkerSchema from "./schemas/issue-worker-result.schema.json";
import envelopeSchema from "./schemas/post-json.schema.json";

const RESULT_SCHEMAS: Record<
	ResultKind,
	{ file: string; schema: Record<string, unknown> }
> = {
	"issue-worker": {
		file: "issue-worker-result.schema.json",
		schema: issueWorkerSchema,
	},
	"ci-gate": { file: "ci-gate-result.schema.json", schema: ciGateSchema },
};

/**
 * Narrows a parsed `POST /webhooks/results` body to {@link WorkflowResultEnvelope}: checks it against
 * post-json.schema.json, then that its `kind` is one the agent takes, then a non-null `result` against that
 * kind's schema.
 *
 * @returns The envelope, or what is wrong with it: `error` for the response and the schema violations (see
 *   `schemaErrors`) in `errors`, empty for an unknown kind.
 */
export function parseResultEnvelope(
	value: unknown,
):
	| { ok: true; envelope: WorkflowResultEnvelope }
	| { ok: false; error: string; errors: string[] } {
	const envelopeErrors = schemaErrors(envelopeSchema, value);
	if (envelopeErrors.length > 0) {
		return {
			ok: false,
			error: "the body does not match post-json.schema.json",
			errors: envelopeErrors,
		};
	}
	const envelope = value as { kind: string; result: unknown };
	if (!Object.hasOwn(RESULT_SCHEMAS, envelope.kind)) {
		return {
			ok: false,
			error: `the agent does not take results of kind ${envelope.kind}`,
			errors: [],
		};
	}
	const { file, schema } = RESULT_SCHEMAS[envelope.kind as ResultKind];
	if (envelope.result !== null) {
		// The pointers are made to point into the envelope, as the sender reads them against the body it sent.
		const resultErrors = schemaErrors(schema, envelope.result).map((error) =>
			error.startsWith("/:") ? `/result${error.slice(1)}` : `/result${error}`,
		);
		if (resultErrors.length > 0) {
			return {
				ok: false,
				error: `the result does not match ${file}`,
				errors: resultErrors,
			};
		}
	}
	return { ok: true, envelope: value as WorkflowResultEnvelope };
}
