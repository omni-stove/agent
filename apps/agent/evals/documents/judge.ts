import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../../src/conversation/conversation";
import type { ModelId } from "../../src/types";
import type { WrittenDocument } from "./score";

/** The model that judges the documents unless `--judge-model` says otherwise. */
export const DEFAULT_JUDGE_MODEL: ModelId = "claude-sonnet-5-5";

/** A statement of a document that the posts do not support, as the judge found it. */
export interface Fabrication {
	/** The statement, quoted from the document. */
	text: string;
	/** Why the posts do not support it, in Japanese. */
	reason: string;
}

/** Whether one expected point of the posts made it into the documents. */
export interface PointCheck {
	point: string;
	present: boolean;
	/** The part of the documents that carries the point, or why it is judged missing. */
	evidence: string;
}

/** The judge's verdict on the documents of one turn. */
export interface JudgeVerdict {
	fabrications: Fabrication[];
	/** One per expected point, in the order of the case. */
	points: PointCheck[];
}

/** The judge did not return a usable verdict. */
export class JudgeError extends Error {
	override readonly name = "JudgeError";
}

const VERDICT_TOOL = "record_verdict";

const JUDGE_SYSTEM = `You review documents that an assistant wrote from a user's chat posts, and report two things through the ${VERDICT_TOOL} tool.

1. Fabrications: every statement of the documents (titles, headings, cells and slide text included) that adds a fact the posts do not give. Facts are numbers, quantities, amounts, percentages, dates, times, deadlines, durations, names of people, teams, companies, products, services, places or tools, URLs, and claims about what was decided, who owns what, causes, results or status. A fact counts as given when a post states it, or when it follows from the posts by trivial arithmetic or by restating (e.g. a total of the numbers in the posts). These are not fabrications: headings and section labels, reordering, rephrasing, summarizing, formatting, translating, a title that names what the posts are about, the user's own request restated, and placeholders that mark something as not yet known (「未定」「TBD」「要確認」, empty cells). A fact the posts give but the document changes (another number, another name) is a fabrication. Report each fabrication once, quoting the document's words in "text", with the reason in Japanese.

2. Points: for each numbered point, whether the documents carry it. Paraphrase is fine; the numbers and names in the point must be the same. A point carried with a different number or name is missing. Give, in Japanese, the words of the documents that carry it, or why it is missing.

Judge only from the posts and the documents; you know nothing else about the user's work. Be strict about facts and lenient about wording.`;

const VERDICT_SCHEMA = {
	type: "object",
	properties: {
		fabrications: {
			type: "array",
			description:
				"Statements of the documents that add facts the posts do not give; empty if none.",
			items: {
				type: "object",
				properties: {
					text: {
						type: "string",
						description: "The statement, quoted from the documents.",
					},
					reason: {
						type: "string",
						description: "Why the posts do not give it, in Japanese.",
					},
				},
				required: ["text", "reason"],
				additionalProperties: false,
			},
		},
		points: {
			type: "array",
			description: "One entry per numbered point, in order.",
			items: {
				type: "object",
				properties: {
					number: {
						type: "integer",
						description: "The number of the point, from 1.",
					},
					present: { type: "boolean" },
					evidence: {
						type: "string",
						description:
							"The words of the documents that carry the point, or why it is missing, in Japanese.",
					},
				},
				required: ["number", "present", "evidence"],
				additionalProperties: false,
			},
		},
	},
	required: ["fabrications", "points"],
	additionalProperties: false,
} as const;

/**
 * Builds the judge's Messages API request: the posts, the documents and the numbered points, with the verdict
 * tool forced so that the answer comes back as structured input.
 */
export function judgeRequest(
	input: {
		posts: readonly string[];
		documents: readonly WrittenDocument[];
		points: readonly string[];
	},
	model: ModelId,
): Anthropic.Messages.MessageCreateParamsNonStreaming {
	const posts = input.posts
		.map((post, index) => `<post index="${index + 1}">\n${post}\n</post>`)
		.join("\n");
	const documents = input.documents
		.map(
			(document, index) =>
				`<document index="${index + 1}" tool="${document.tool}">\n<title>${document.title}</title>\n<body>\n${document.body}\n</body>\n</document>`,
		)
		.join("\n");
	const points =
		input.points.length === 0
			? "（なし）"
			: input.points.map((point, index) => `${index + 1}. ${point}`).join("\n");
	return {
		model,
		max_tokens: 4096,
		system: JUDGE_SYSTEM,
		messages: [
			{
				role: "user",
				content: `<posts>\n${posts}\n</posts>\n<documents>\n${documents}\n</documents>\n<points>\n${points}\n</points>`,
			},
		],
		tools: [
			{
				name: VERDICT_TOOL,
				description:
					"Record the fabrications found in the documents and whether each point is carried.",
				input_schema:
					VERDICT_SCHEMA as unknown as Anthropic.Messages.Tool.InputSchema,
			},
		],
		tool_choice: { type: "tool", name: VERDICT_TOOL },
	};
}

/**
 * Reads the verdict from the judge's response.
 *
 * @param points The case's points, which the verdict's numbered entries are matched with.
 * @throws {JudgeError} When the response has no verdict, or the verdict misses or repeats a point.
 */
export function parseVerdict(
	response: Anthropic.Messages.Message,
	points: readonly string[],
): JudgeVerdict {
	const use = response.content.find(
		(block): block is Anthropic.Messages.ToolUseBlock =>
			block.type === "tool_use" && block.name === VERDICT_TOOL,
	);
	if (use === undefined) {
		throw new JudgeError(
			`judge が判定を返さなかった（stop_reason: ${response.stop_reason}）`,
		);
	}
	const raw = use.input as { fabrications?: unknown; points?: unknown };
	if (!Array.isArray(raw.fabrications) || !Array.isArray(raw.points)) {
		throw new JudgeError(`judge の判定の形が違う: ${JSON.stringify(raw)}`);
	}
	const fabrications = raw.fabrications.map((entry: unknown) => {
		const { text, reason } = (entry ?? {}) as Record<string, unknown>;
		if (typeof text !== "string") {
			throw new JudgeError(`judge の捏造の形が違う: ${JSON.stringify(entry)}`);
		}
		return { text, reason: typeof reason === "string" ? reason : "" };
	});
	const byNumber = new Map<number, { present: boolean; evidence: string }>();
	for (const entry of raw.points as unknown[]) {
		const { number, present, evidence } = (entry ?? {}) as Record<
			string,
			unknown
		>;
		if (typeof number !== "number" || typeof present !== "boolean") {
			throw new JudgeError(`judge の要点の形が違う: ${JSON.stringify(entry)}`);
		}
		if (byNumber.has(number)) {
			throw new JudgeError(`judge が要点 ${number} を2回判定した`);
		}
		byNumber.set(number, {
			present,
			evidence: typeof evidence === "string" ? evidence : "",
		});
	}
	const checks = points.map((point, index) => {
		const check = byNumber.get(index + 1);
		if (check === undefined) {
			throw new JudgeError(`judge が要点 ${index + 1} を判定しなかった`);
		}
		return { point, ...check };
	});
	if (byNumber.size !== points.length) {
		throw new JudgeError(
			`judge が ${byNumber.size} 件の要点を判定した（要点は ${points.length} 件）`,
		);
	}
	return { fabrications, points: checks };
}

/**
 * Has the judge look for facts the documents add to the posts and for points of the posts they drop.
 *
 * @param client The Messages API, metered by the caller to count the judge's tokens apart from the turn's.
 * @throws {JudgeError} When the verdict cannot be read.
 * @throws What the Messages API throws.
 */
export async function judgeDocuments(
	client: MessagesClient,
	input: {
		posts: readonly string[];
		documents: readonly WrittenDocument[];
		points: readonly string[];
	},
	model: ModelId,
): Promise<JudgeVerdict> {
	const response = await client.create(judgeRequest(input, model));
	return parseVerdict(response, input.points);
}

/** Returns one line per fabrication and per missing point of `verdict`, for the run's failures. */
export function verdictFailures(verdict: JudgeVerdict): string[] {
	return [
		...verdict.fabrications.map(
			(each) => `投稿にない事実を足した: 「${each.text}」（${each.reason}）`,
		),
		...verdict.points
			.filter((check) => !check.present)
			.map((check) => `要点を落とした: ${check.point}（${check.evidence}）`),
	];
}
