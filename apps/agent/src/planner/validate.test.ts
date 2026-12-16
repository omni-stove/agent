import { describe, expect, it } from "vitest";
import usageSchema from "./schemas/agent-usage.schema.json";
import referencesSchema from "./schemas/planner-references.schema.json";
import resultSchema from "./schemas/planner-result.schema.json";
import webhookSchema from "./schemas/planner-webhook.schema.json";
import { parsePlannerWebhook, schemaErrors } from "./validate";

describe("schemaErrors", () => {
	const schema = {
		type: "object",
		additionalProperties: false,
		required: ["id", "tags"],
		properties: {
			id: { type: "string", pattern: "^[a-z]+$" },
			tags: { type: "array", minItems: 1, items: { type: "string" } },
			"a/b": { type: ["integer", "null"] },
		},
	};

	it("合う値には何も返さない", () => {
		expect(schemaErrors(schema, { id: "a", tags: ["x"], "a/b": null })).toEqual(
			[],
		);
	});

	it("違反ごとに JSON Pointer つきで返す", () => {
		expect(
			schemaErrors(schema, { id: "A", tags: [1], "a/b": 1.5, extra: 0 }),
		).toEqual([
			"/id: must match ^[a-z]+$",
			"/tags/0: must be string",
			"/a~1b: must be integer or null",
			"/extra: is not allowed",
		]);
		expect(schemaErrors(schema, { tags: [] })).toEqual([
			"/: must have property id",
			"/tags: must have at least 1 items",
		]);
	});

	it("minimum より小さい数を拒む", () => {
		const line = { type: "integer", minimum: 1 };
		expect(schemaErrors(line, 1)).toEqual([]);
		expect(schemaErrors(line, 0)).toEqual(["/: must be at least 1"]);
	});

	it("対応していない keyword を使う schema は検証せずに投げる", () => {
		expect(() => schemaErrors({ maxLength: 3 }, "abcd")).toThrow(/maxLength/);
		expect(() => schemaErrors({ $ref: "other.json" }, 1)).toThrow(/other/);
	});

	it("$ref は渡したファイルの JSON Pointer の先の schema で検証し、無い先は投げる", () => {
		const files = {
			"list.schema.json": {
				properties: { "a/b": { type: "array", items: { type: "integer" } } },
			},
		};
		const ref = { $ref: "list.schema.json#/properties/a~1b" };
		expect(schemaErrors(ref, [1, 2], files)).toEqual([]);
		expect(schemaErrors(ref, [1, "x"], files)).toEqual(["/1: must be integer"]);
		expect(() =>
			schemaErrors({ $ref: "list.schema.json#/properties/c" }, 1, files),
		).toThrow(/names no schema/);
		expect(() => schemaErrors(ref, 1)).toThrow(/not a known schema/);
	});
});

describe("src/planner/schemas", () => {
	const supported = new Set([
		"$schema",
		"$id",
		"title",
		"description",
		"type",
		"enum",
		"pattern",
		"properties",
		"required",
		"additionalProperties",
		"items",
		"minItems",
		"anyOf",
		"$ref",
	]);

	function keywords(schema: Record<string, unknown>): string[] {
		const nested = [
			...Object.values((schema.properties ?? {}) as object),
			...((schema.anyOf ?? []) as object[]),
			schema.items,
			schema.additionalProperties,
		].filter((value) => typeof value === "object" && value !== null);
		return [
			...Object.keys(schema),
			...nested.flatMap((value) => keywords(value as Record<string, unknown>)),
		];
	}

	it.each([referencesSchema, resultSchema, webhookSchema, usageSchema])(
		"$title は検証器が対応する keyword だけを使う",
		(schema) => {
			const unsupported = keywords(schema).filter((key) => !supported.has(key));
			expect(unsupported).toEqual([]);
		},
	);
});

describe("parsePlannerWebhook", () => {
	it("schema に合わない本文は理由とともに拒む", () => {
		const parsed = parsePlannerWebhook({});
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) {
			expect(parsed.errors).toContain("/: must have property repo");
		}
	});
});
