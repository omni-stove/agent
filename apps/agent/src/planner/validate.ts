import agentUsageSchema from "./schemas/agent-usage.schema.json";
import plannerResultSchema from "./schemas/planner-result.schema.json";
import plannerWebhookSchema from "./schemas/planner-webhook.schema.json";
import type { AgentUsage, PlannerWebhook } from "./types";

/** A JSON Schema, as imported from a schema file. */
export type Schema = { [keyword: string]: unknown };

/** The schema files a `$ref` may name, by file name. */
export type SchemaFiles = Readonly<Record<string, Schema>>;

// Keywords that only document the schema and never reject a value.
const ANNOTATIONS = new Set(["$schema", "$id", "title", "description"]);
const ASSERTIONS = new Set([
	"type",
	"enum",
	"pattern",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"minItems",
	"maxItems",
	"minimum",
	"anyOf",
	"$ref",
]);

// $ref in the copied schemas names a sibling file, as in omni-stove/.github's schemas/.
const SCHEMAS_BY_FILE: SchemaFiles = {
	"agent-usage.schema.json": agentUsageSchema,
	"planner-result.schema.json": plannerResultSchema,
	"planner-webhook.schema.json": plannerWebhookSchema,
};

/**
 * Checks `value` against a JSON Schema (2020-12) from src/planner/schemas/ and returns what is wrong with it.
 *
 * Only the keywords the planner, proposer, investigator and result schemas use are implemented (type, enum, pattern,
 * properties, required, additionalProperties, items, minItems, maxItems, minimum, anyOf, and $ref to a sibling schema file, optionally
 * with a JSON Pointer fragment such as `other.schema.json#/properties/items`). Reaching a subschema that
 * uses any other keyword throws instead of half-checking the value, so that a schema update copied from
 * omni-stove/.github that needs more of JSON Schema is noticed rather than silently accepted.
 *
 * @param files The schema files a `$ref` may name; defaults to those of src/planner/schemas/. Another directory's
 *   schemas (src/proposals/schemas/) pass their own, as their `agent-usage.schema.json` is a copy of their own.
 * @returns One message per violation, each starting with the JSON Pointer of the offending value (`/` for the
 *   root); an empty array when the value is valid.
 * @throws If the schema uses an unsupported keyword, or a `$ref` that is not a known schema file or names a
 *   fragment that is not in it.
 */
export function schemaErrors(
	schema: Schema,
	value: unknown,
	files: SchemaFiles = SCHEMAS_BY_FILE,
): string[] {
	const errors: string[] = [];
	check(schema, value, "", errors, files);
	return errors;
}

/**
 * Narrows a parsed webhook body to {@link PlannerWebhook} by checking it against planner-webhook.schema.json.
 *
 * @returns The body, or the violations (see {@link schemaErrors}) when it does not match.
 */
export function parsePlannerWebhook(
	value: unknown,
): { ok: true; webhook: PlannerWebhook } | { ok: false; errors: string[] } {
	const errors = schemaErrors(plannerWebhookSchema, value);
	return errors.length === 0
		? { ok: true, webhook: value as PlannerWebhook }
		: { ok: false, errors };
}

/**
 * Narrows a workflow's usage (the `usage.json` of its `agent-usage` artifact) to {@link AgentUsage} by checking
 * it against agent-usage.schema.json.
 *
 * @returns The usage, or the violations (see {@link schemaErrors}) when it does not match.
 */
export function parseAgentUsage(
	value: unknown,
): { ok: true; usage: AgentUsage } | { ok: false; errors: string[] } {
	const errors = schemaErrors(agentUsageSchema, value);
	return errors.length === 0
		? { ok: true, usage: value as AgentUsage }
		: { ok: false, errors };
}

function check(
	schema: Schema,
	value: unknown,
	path: string,
	errors: string[],
	files: SchemaFiles,
): void {
	for (const keyword of Object.keys(schema)) {
		if (!ANNOTATIONS.has(keyword) && !ASSERTIONS.has(keyword)) {
			throw new Error(`JSON Schema keyword ${keyword} is not supported`);
		}
	}
	const at = path === "" ? "/" : path;

	if (typeof schema.$ref === "string") {
		check(resolveRef(schema.$ref, files), value, path, errors, files);
	}

	if (Array.isArray(schema.anyOf)) {
		const branches = schema.anyOf as Schema[];
		const failures = branches.map((branch) => {
			const branchErrors: string[] = [];
			check(branch, value, path, branchErrors, files);
			return branchErrors;
		});
		if (failures.every((failure) => failure.length > 0)) {
			// The branch with the fewest violations is the one the sender most likely meant.
			const closest = failures.reduce((best, failure) =>
				failure.length < best.length ? failure : best,
			);
			errors.push(...closest);
		}
	}

	if (schema.type !== undefined) {
		const types = (
			Array.isArray(schema.type) ? schema.type : [schema.type]
		) as string[];
		if (!types.some((type) => hasType(value, type))) {
			errors.push(`${at}: must be ${types.join(" or ")}`);
			return;
		}
	}

	if (
		Array.isArray(schema.enum) &&
		!schema.enum.some((allowed) => allowed === value)
	) {
		errors.push(
			`${at}: must be one of ${schema.enum.map((allowed) => JSON.stringify(allowed)).join(", ")}`,
		);
	}

	if (typeof schema.pattern === "string" && typeof value === "string") {
		if (!new RegExp(schema.pattern, "u").test(value)) {
			errors.push(`${at}: must match ${schema.pattern}`);
		}
	}

	if (
		typeof schema.minimum === "number" &&
		typeof value === "number" &&
		value < schema.minimum
	) {
		errors.push(`${at}: must be at least ${schema.minimum}`);
	}

	if (Array.isArray(value)) {
		if (typeof schema.minItems === "number" && value.length < schema.minItems) {
			errors.push(`${at}: must have at least ${schema.minItems} items`);
		}
		if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
			errors.push(`${at}: must have at most ${schema.maxItems} items`);
		}
		if (isSchema(schema.items)) {
			const items = schema.items;
			value.forEach((item, index) => {
				check(items, item, `${path}/${index}`, errors, files);
			});
		}
	}

	if (isObject(value)) {
		const properties = isSchema(schema.properties)
			? (schema.properties as Record<string, Schema>)
			: {};
		if (Array.isArray(schema.required)) {
			for (const name of schema.required as string[]) {
				if (!Object.hasOwn(value, name)) {
					errors.push(`${at}: must have property ${name}`);
				}
			}
		}
		for (const [name, propertyValue] of Object.entries(value)) {
			const propertyPath = `${path}/${escapePointer(name)}`;
			const propertySchema = Object.hasOwn(properties, name)
				? properties[name]
				: undefined;
			if (propertySchema !== undefined) {
				check(propertySchema, propertyValue, propertyPath, errors, files);
			} else if (schema.additionalProperties === false) {
				errors.push(`${propertyPath}: is not allowed`);
			} else if (isSchema(schema.additionalProperties)) {
				check(
					schema.additionalProperties,
					propertyValue,
					propertyPath,
					errors,
					files,
				);
			}
		}
	}
}

/**
 * Returns the schema `ref` names: a file of `files`, or the subschema at the JSON Pointer after its `#`.
 *
 * @throws If the file is not one of `files`, or the pointer leads to no schema in it.
 */
function resolveRef(ref: string, files: SchemaFiles): Schema {
	const hash = ref.indexOf("#");
	const file = hash === -1 ? ref : ref.slice(0, hash);
	const pointer = hash === -1 ? "" : ref.slice(hash + 1);
	let target: unknown = Object.hasOwn(files, file) ? files[file] : undefined;
	if (target === undefined) {
		throw new Error(`JSON Schema $ref ${ref} is not a known schema`);
	}
	if (pointer !== "") {
		if (!pointer.startsWith("/")) {
			throw new Error(`JSON Schema $ref ${ref} is not a JSON Pointer`);
		}
		for (const token of pointer.slice(1).split("/")) {
			const name = token.replaceAll("~1", "/").replaceAll("~0", "~");
			target =
				isObject(target) && Object.hasOwn(target, name)
					? target[name]
					: undefined;
		}
	}
	if (!isSchema(target)) {
		throw new Error(`JSON Schema $ref ${ref} names no schema`);
	}
	return target;
}

function hasType(value: unknown, type: string): boolean {
	switch (type) {
		case "object":
			return isObject(value);
		case "array":
			return Array.isArray(value);
		case "string":
			return typeof value === "string";
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "number":
			return typeof value === "number" && Number.isFinite(value);
		case "boolean":
			return typeof value === "boolean";
		case "null":
			return value === null;
		default:
			throw new Error(`JSON Schema type ${type} is not supported`);
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSchema(value: unknown): value is Schema {
	return isObject(value);
}

function escapePointer(name: string): string {
	return name.replaceAll("~", "~0").replaceAll("/", "~1");
}
