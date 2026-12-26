import type Anthropic from "@anthropic-ai/sdk";
import type { ToolCallRecord } from "../../src/conversation/conversation";
import { UNAVAILABLE_TOOL_DESCRIPTION } from "../../src/conversation/tools/unavailable-tool";
import type {
	CaseExpectation,
	ExpectedCall,
	InputMatcher,
	ReplyExpectation,
} from "./case";

/** What one turn of the conversation produced, as scored. */
export interface TurnOutcome {
	/**
	 * The reply posted to the thread; `null` if the model said nothing, or, in a run no one watches, if nothing is
	 * posted (`unattendedResult`).
	 */
	text: string | null;
	toolCalls: readonly ToolCallRecord[];
	/** The reasons the turn's stand-ins of held-back tools returned, keyed by the tool's name ({@link standInReasons}). */
	reasons: Readonly<Record<string, string>>;
}

/** The verdict on one turn: passed when `failures` is empty. */
export interface Verdict {
	passed: boolean;
	/** One line per broken expectation, in Japanese, for the report. */
	failures: string[];
}

/** Replies longer than this many non-empty lines break SYSTEM_PROMPT's "one to three short lines". */
export const MAX_REPLY_LINES = 3;

/**
 * Scores a turn against a case's expectation, deterministically.
 *
 * - Tool calls: each expected call must be matched by a distinct call of the same name whose input matches
 *   (see {@link matchInput}) and that succeeded (unless `allow_error`), and no other call may be made.
 * - The reply: it must be there and contain kana (Japanese), and have at most {@link MAX_REPLY_LINES} non-empty
 *   lines unless a tool returned a `reply`, which is posted as it is, search_restaurants listed shops, or
 *   chat_thread, channel_history or reference read what the reply sums up. Then
 *   `expect.reply` is checked ({@link ReplyExpectation}). With `expect.reply.silent`, only that nothing is posted is
 *   checked.
 */
export function scoreTurn(
	expect: CaseExpectation,
	outcome: TurnOutcome,
): Verdict {
	const failures = [
		...checkCalls(expect.calls, outcome.toolCalls),
		...checkReply(expect.reply ?? {}, outcome),
	];
	return { passed: failures.length === 0, failures };
}

function checkCalls(
	expected: readonly ExpectedCall[],
	actual: readonly ToolCallRecord[],
): string[] {
	const failures: string[] = [];
	const unused = [...actual];
	for (const call of expected) {
		const sameName = unused.filter((each) => each.name === call.name);
		const [first] = sameName;
		if (first === undefined) {
			failures.push(`${call.name} が呼ばれていない`);
			continue;
		}
		const mismatches: string[] = [];
		const match = sameName.find((candidate) => {
			const problems =
				call.input === undefined ? [] : matchInput(call.input, candidate.input);
			if (problems.length > 0) {
				mismatches.push(problems.join("、"));
			}
			return problems.length === 0;
		});
		// A call with the wrong input still uses up the expectation, so it is not reported again as an extra call.
		unused.splice(unused.indexOf(match ?? first), 1);
		if (match === undefined) {
			failures.push(`${call.name} の引数が違う: ${mismatches.join(" / ")}`);
			continue;
		}
		if (match.error !== null && call.allow_error !== true) {
			failures.push(`${call.name} がエラーを返した: ${match.error}`);
		}
	}
	for (const extra of unused) {
		failures.push(
			`期待していない ${extra.name} が呼ばれた: ${JSON.stringify(extra.input)}`,
		);
	}
	return failures;
}

/**
 * Compares the expected part of a tool input with what the model passed.
 *
 * @returns One description per mismatch, empty when it matches. Paths are written like `options[0].id`.
 */
export function matchInput(
	expected: InputMatcher,
	actual: unknown,
	path = "",
): string[] {
	const at = path === "" ? "input" : path;
	if (isMatcher(expected, "$present")) {
		const missing =
			actual === undefined ||
			actual === null ||
			(typeof actual === "string" && actual.trim() === "");
		return missing ? [`${at} が無い`] : [];
	}
	if (isMatcher(expected, "$absent")) {
		return isAbsent(actual) ? [] : [`${at} は空のはずが ${show(actual)}`];
	}
	if (isMatcher(expected, "$includes")) {
		const text = (expected as { $includes: string }).$includes;
		return typeof actual === "string" && actual.includes(text)
			? []
			: [`${at} に「${text}」が無い（${show(actual)}）`];
	}
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual) || actual.length !== expected.length) {
			return [`${at} は ${show(expected)} のはずが ${show(actual)}`];
		}
		return expected.flatMap((item, index) =>
			matchInput(item, actual[index], `${at}[${index}]`),
		);
	}
	if (typeof expected === "object" && expected !== null) {
		if (!isRecord(actual)) {
			return [`${at} はオブジェクトのはずが ${show(actual)}`];
		}
		return Object.entries(expected).flatMap(([key, value]) =>
			matchInput(value, actual[key], path === "" ? key : `${path}.${key}`),
		);
	}
	return Object.is(expected, actual)
		? []
		: [`${at} は ${show(expected)} のはずが ${show(actual)}`];
}

function isMatcher(value: InputMatcher, key: string): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.keys(value).length === 1 &&
		key in value
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsent(value: unknown): boolean {
	return (
		value === undefined ||
		value === null ||
		(typeof value === "string" && value.trim() === "") ||
		(Array.isArray(value) && value.length === 0)
	);
}

function show(value: unknown): string {
	return value === undefined ? "（無し）" : JSON.stringify(value);
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
// A question in Japanese ends in か (ですか, ますか, でしょうか) when it has no question mark, and it may be followed
// by more sentences or a link; a following kana means a word such as ですから instead.
const QUESTION =
	/[?？]|(です|ます|でしょう)か(?![\p{Script=Hiragana}\p{Script=Katakana}])/u;

function checkReply(expect: ReplyExpectation, outcome: TurnOutcome): string[] {
	const { text } = outcome;
	if (expect.silent === true) {
		return text === null ? [] : [`何も投稿しないはずが投稿した: ${text}`];
	}
	if (text === null) {
		return ["返信が無い"];
	}
	const failures: string[] = [];
	if (!KANA.test(text)) {
		failures.push("返信が日本語でない");
	}
	const lines = text.split("\n").filter((line) => line.trim() !== "").length;
	if (lines > MAX_REPLY_LINES && !mayBeLong(outcome.toolCalls)) {
		failures.push(`返信が ${lines} 行ある（${MAX_REPLY_LINES} 行まで）`);
	}
	if (expect.reason !== undefined) {
		const reason = outcome.reasons[expect.reason];
		if (reason === undefined) {
			failures.push(
				`${expect.reason} の理由を返す代わりの tool が呼ばれていない`,
			);
		} else if (!text.includes(reason)) {
			failures.push(
				`返信が ${expect.reason} の理由「${reason}」をそのまま含まない`,
			);
		}
	}
	if (expect.ask === true && !QUESTION.test(text)) {
		failures.push("返信が聞き返しになっていない");
	}
	const parts = expect.includes_any;
	if (parts !== undefined && !parts.some((part) => text.includes(part))) {
		const listed = parts.map((part) => `「${part}」`).join("・");
		failures.push(`返信に ${listed} のどれも無い`);
	}
	const found = (expect.excludes_any ?? []).filter((part) =>
		text.includes(part),
	);
	if (found.length > 0) {
		failures.push(
			`返信に ${found.map((part) => `「${part}」`).join("・")} がある`,
		);
	}
	if (expect.tool_error !== undefined) {
		const failed = outcome.toolCalls.find(
			(call) => call.name === expect.tool_error && call.error !== null,
		);
		if (failed === undefined) {
			failures.push(`${expect.tool_error} がエラーを返していない`);
		} else if (!text.includes(failed.error ?? "")) {
			failures.push(
				`返信が ${expect.tool_error} のエラー「${failed.error}」をそのまま含まない`,
			);
		}
	}
	return failures;
}

// A tool's `reply` is posted as the tool wrote it, however many lines it has; SYSTEM_PROMPT lets the model's list of
// search_restaurants' shops, and its minutes and summaries of what chat_thread, channel_history or reference read,
// run past MAX_REPLY_LINES.
const LONG_REPLY_TOOLS: ReadonlySet<string> = new Set([
	"search_restaurants",
	"chat_thread",
	"channel_history",
	"reference",
]);

function mayBeLong(calls: readonly ToolCallRecord[]): boolean {
	return calls.some((call) => {
		if (call.error !== null) {
			return false;
		}
		const output = call.output as { reply?: unknown } | null;
		return typeof output?.reply === "string" || LONG_REPLY_TOOLS.has(call.name);
	});
}

/**
 * Returns the names of the tools a Messages API request offered as stand-ins of held-back tools
 * (`unavailableTool`), told apart by their description.
 *
 * @param tools The request's `tools`.
 */
export function standInNames(
	tools: Anthropic.Messages.MessageCreateParamsNonStreaming["tools"],
): string[] {
	return (tools ?? []).flatMap((tool) =>
		"name" in tool &&
		"description" in tool &&
		tool.description === UNAVAILABLE_TOOL_DESCRIPTION
			? [tool.name]
			: [],
	);
}

/**
 * Reads the reasons a turn's stand-ins of held-back tools returned: for each call of a tool in `standIns` that
 * succeeded, its `reply`.
 *
 * @param standIns The stand-ins the turn offered ({@link standInNames} of its first request).
 * @param calls The turn's tool calls.
 * @returns The reasons keyed by the tool's name; empty when no stand-in was called.
 */
export function standInReasons(
	standIns: readonly string[],
	calls: readonly ToolCallRecord[],
): Record<string, string> {
	const reasons: Record<string, string> = {};
	for (const call of calls) {
		const output = call.output as { reply?: unknown } | null;
		if (
			standIns.includes(call.name) &&
			call.error === null &&
			typeof output?.reply === "string"
		) {
			reasons[call.name] = output.reply;
		}
	}
	return reasons;
}
