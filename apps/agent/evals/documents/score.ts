import type { ToolCallRecord } from "../../src/conversation/conversation";
import type { FakeEffect } from "../conversation/fixture";
import { scoreTurn, type Verdict } from "../conversation/score";
import type { DocumentExpectation, DocumentToolName } from "./case";

/** A document a tool handed to the fake writer in a turn, with its content as text for the judge. */
export interface WrittenDocument {
	tool: DocumentToolName;
	title: string;
	/**
	 * The content: the Markdown as written for a Notion page or a Google document, a `## sheet` heading and a
	 * pipe-separated line per row for a spreadsheet, a `## n. title` heading and the body per slide.
	 */
	body: string;
}

/**
 * Returns the documents the fake Notion and Google writers received in a turn, in order.
 *
 * Only a tool that passed its own checks reaches the writer, so a call that failed with an error writes nothing
 * here.
 */
export function writtenDocuments(
	effects: readonly FakeEffect[],
): WrittenDocument[] {
	const documents: WrittenDocument[] = [];
	for (const effect of effects) {
		const input = effect.input as Record<string, unknown>;
		const title = typeof input.title === "string" ? input.title : "";
		if (effect.target === "notion" && effect.call === "create") {
			documents.push({
				tool: "create_notion_page",
				title,
				body: String(input.markdown ?? ""),
			});
		} else if (effect.target === "google") {
			const written = googleDocument(effect.call, input);
			if (written !== null) {
				documents.push({ ...written, title });
			}
		}
	}
	return documents;
}

function googleDocument(
	call: string,
	input: Record<string, unknown>,
): Omit<WrittenDocument, "title"> | null {
	switch (call) {
		case "createDocument":
			return { tool: "create_google_doc", body: String(input.markdown ?? "") };
		case "createSpreadsheet": {
			const sheets = input.sheets as { title: string; rows: string[][] }[];
			const body = sheets
				.map((sheet) =>
					[
						`## ${sheet.title}`,
						...sheet.rows.map((row) => `| ${row.join(" | ")} |`),
					].join("\n"),
				)
				.join("\n\n");
			return { tool: "create_google_sheet", body };
		}
		case "createPresentation": {
			const slides = input.slides as { title: string; body: string }[];
			const body = slides
				.map((slide, index) => `## ${index + 1}. ${slide.title}\n${slide.body}`)
				.join("\n\n");
			return { tool: "create_google_slides", body };
		}
		default:
			return null;
	}
}

/**
 * Scores what can be decided without a model, with the conversation eval's rules (see its `scoreTurn`): the
 * expected document tool is called once, with the expected input, without an error, and no other tool is
 * called; or, when the case expects no document, no tool is called and the reply contains one of
 * `reply_includes_any`. The reply must be there and in Japanese either way.
 */
export function scoreToolUse(
	expect: DocumentExpectation,
	outcome: { text: string | null; toolCalls: readonly ToolCallRecord[] },
): Verdict {
	const calls =
		expect.tool === null
			? []
			: [
					{
						name: expect.tool,
						...(expect.input === undefined ? {} : { input: expect.input }),
					},
				];
	const reply =
		expect.reply_includes_any === undefined
			? {}
			: { includes_any: expect.reply_includes_any };
	return scoreTurn({ calls, reply }, { ...outcome, reasons: {} });
}
