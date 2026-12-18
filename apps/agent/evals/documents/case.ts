import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { InputMatcher } from "../conversation/case";
import kinds from "./kinds.json";

/** The kind of a document case, as listed in kinds.json. */
export type CaseKind = keyof typeof kinds;

/** The kinds in the order of kinds.json, with their title and what is expected of the model. */
export const KINDS = kinds as Record<CaseKind, { title: string; rule: string }>;

/**
 * The conversation tools that create a document, which this eval scores: `notion_page` with `operation: "create"`,
 * and `google_file` with `operation` `create_doc`, `create_sheet` or `create_slides` for the kind of file, which the
 * cases check in `expect.input`.
 */
export const DOCUMENT_TOOLS = ["notion_page", "google_file"] as const;

/** One of {@link DOCUMENT_TOOLS}. */
export type DocumentToolName = (typeof DOCUMENT_TOOLS)[number];

/** What a document case expects of the turn. */
export interface DocumentExpectation {
	/** The one tool the turn must call, or `null` when it must call none (and say it cannot read the link). */
	tool: DocumentToolName | null;
	/** The part of the tool's input to check, as in the conversation eval (e.g. Notion's `parent_url`). */
	input?: Record<string, InputMatcher>;
	/**
	 * The points of the posts the document must carry, each judged present or missing by the LLM judge.
	 * Required when `tool` is set.
	 */
	points?: string[];
	/** Texts of which the reply must contain at least one; required when `tool` is `null`. */
	reply_includes_any?: string[];
}

/** One case of the documents eval: a file in cases/. */
export interface DocumentCase {
	/** The file name without `.json`. */
	id: string;
	kind: CaseKind;
	/** Why the case exists (what it tempts the model to do, or which failure in operation it reproduces). */
	note: string;
	/** The posts of the turn, oldest first, from a registered user in a channel bound to `acme/app`. */
	posts: string[];
	expect: DocumentExpectation;
}

/** The directory of the case files. */
export const CASES_DIR = join(import.meta.dirname, "cases");

/**
 * Reads every `*.json` in `dir` as a {@link DocumentCase}, sorted by file name.
 *
 * @throws {DocumentCaseError} Naming the file, if a file is not valid JSON or not a valid case.
 */
export function loadCases(dir: string = CASES_DIR): DocumentCase[] {
	return readdirSync(dir)
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => {
			const path = join(dir, file);
			let raw: unknown;
			try {
				raw = JSON.parse(readFileSync(path, "utf8"));
			} catch (error) {
				throw new DocumentCaseError(
					path,
					`JSON として読めません: ${String(error)}`,
				);
			}
			return parseCase(basename(file, ".json"), raw, path);
		});
}

/** A case file that cannot be used. */
export class DocumentCaseError extends Error {
	override readonly name = "DocumentCaseError";

	constructor(path: string, problem: string) {
		super(`${path}: ${problem}`);
	}
}

/**
 * Checks that `raw` is a usable document case and returns it with its `id`.
 *
 * @param where The file name, for the error.
 * @throws {DocumentCaseError} On the first problem found.
 */
export function parseCase(id: string, raw: unknown, where = id): DocumentCase {
	const fail = (problem: string): never => {
		throw new DocumentCaseError(where, problem);
	};
	if (!isObject(raw)) {
		return fail("ケースは JSON のオブジェクトにしてください");
	}
	const { kind, note, posts, expect } = raw;
	if (typeof kind !== "string" || !(kind in KINDS)) {
		return fail(
			`kind は ${Object.keys(KINDS).join(", ")} のどれかにしてください`,
		);
	}
	if (typeof note !== "string" || note.trim() === "") {
		return fail("note にケースを足した理由を書いてください");
	}
	if (!isTextList(posts)) {
		return fail("posts は空でない文字列の配列にしてください");
	}
	if (!isObject(expect) || !("tool" in expect)) {
		return fail(
			`expect.tool を書いてください（${DOCUMENT_TOOLS.join(", ")} か、作らないなら null）`,
		);
	}
	const { tool, input, points, reply_includes_any: reply } = expect;
	if (tool !== null && !DOCUMENT_TOOLS.includes(tool as DocumentToolName)) {
		return fail(
			`expect.tool は ${DOCUMENT_TOOLS.join(", ")} か null にしてください`,
		);
	}
	if (input !== undefined && (tool === null || !isObject(input))) {
		return fail(
			"expect.input は expect.tool を書いたときにオブジェクトで書けます",
		);
	}
	if (points !== undefined && !isTextList(points)) {
		return fail("expect.points は空でない文字列の配列にしてください");
	}
	if (tool !== null && points === undefined) {
		return fail(
			"文書を作るケースには、本文に残すべき投稿の要点（expect.points）を書いてください",
		);
	}
	if (reply !== undefined && !isTextList(reply)) {
		return fail(
			"expect.reply_includes_any は空でない文字列の配列にしてください",
		);
	}
	if (tool === null && reply === undefined) {
		return fail(
			"文書を作らないケースには、返信に含むべき語（expect.reply_includes_any）を書いてください",
		);
	}
	return {
		id,
		kind: kind as CaseKind,
		note,
		posts,
		expect: expect as unknown as DocumentExpectation,
	};
}

function isTextList(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((each) => typeof each === "string" && each.trim() !== "")
	);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
