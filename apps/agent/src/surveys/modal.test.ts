import { createHmac } from "node:crypto";
import { Chat, type ModalElement, type StateAdapter } from "chat";
import { describe, expect, it } from "vitest";
import { FileInputSlackAdapter } from "../chat/platforms/slack-file-input";
import { withMultiSelects } from "../chat/platforms/slack-multi-select";
import { UPLOAD_FIELD, UPLOAD_ROLE_FIELD } from "../images/fields";
import { SURVEY_CHOICES_FIELD } from "./fields";
import {
	answerModal,
	answerRefusal,
	readAnswerModal,
	SURVEY_ANSWER_MODAL,
	SURVEY_CHOICE_FIELD,
	SURVEY_TEXT_FIELD,
} from "./modal";
import type { Survey, SurveyAnswer } from "./types";

const SIGNING_SECRET = "secret";

function survey(overrides: Partial<Survey> = {}): Survey {
	return {
		id: 7,
		requester: { platform: "slack", userId: "UREQ00001" },
		threadId: "slack:CASK00001:1700000000.000100",
		confirmationMessageId: "1700000000.000200",
		channelId: "CPOST0001",
		questionPost: {
			messageId: "1700000000.000300",
			threadId: "slack:CPOST0001:1700000000.000300",
		},
		question: "来週の出社日は？",
		answerType: "multiple",
		options: ["月", "火", "水"],
		visibility: "named",
		deadlineAt: Date.UTC(2026, 11, 25, 9, 0),
		remindAt: null,
		remindedAt: null,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		status: "open",
		lease: null,
		createdAt: 0,
		updatedAt: 0,
		sentAt: 1,
		endedAt: null,
		...overrides,
	};
}

function previous(
	value: { choices: string[] } | { text: string },
): SurveyAnswer {
	return {
		surveyId: 7,
		userId: "UAKI00001",
		choices: "choices" in value ? value.choices : null,
		text: "text" in value ? value.text : null,
		answeredAt: 0,
	};
}

/** What the Chat SDK hands a submit handler, as far as {@link readAnswerModal} reads it. */
function submitted(
	modal: ModalElement,
	values: Record<string, string>,
	selected?: string[],
) {
	return {
		privateMetadata: modal.privateMetadata,
		values,
		raw:
			selected === undefined
				? {}
				: {
						view: {
							state: {
								values: {
									[SURVEY_CHOICES_FIELD]: {
										[SURVEY_CHOICES_FIELD]: {
											type: "multi_static_select",
											selected_options: selected.map((value) => ({ value })),
										},
									},
								},
							},
						},
					},
	};
}

describe("answerModal", () => {
	it("1 つ選ぶ質問は選択肢の select にし、前の回答を選んだ状態で開く", () => {
		const modal = answerModal({
			survey: survey({ answerType: "single" }),
			previous: previous({ choices: ["火"] }),
		});
		expect(modal.callbackId).toBe(SURVEY_ANSWER_MODAL);
		expect(modal.children.at(-1)).toMatchObject({
			id: SURVEY_CHOICE_FIELD,
			initialOption: "1",
			options: [
				{ label: "月", value: "0" },
				{ label: "火", value: "1" },
				{ label: "水", value: "2" },
			],
		});
	});

	it("自由記述の質問は、前の回答を入れた入力欄で開く", () => {
		const modal = answerModal({
			survey: survey({ answerType: "free_text", options: [] }),
			previous: previous({ text: "木曜" }),
		});
		expect(modal.children.at(-1)).toMatchObject({
			id: SURVEY_TEXT_FIELD,
			initialValue: "木曜",
			multiline: true,
		});
	});

	it("質問に紛れ込んだメンションは、通知されない文字にする", () => {
		const modal = answerModal({
			survey: survey({ question: "<!channel> <@U0EVIL001> いつ？" }),
			previous: null,
		});
		expect(JSON.stringify(modal)).not.toMatch(/<!channel>|<@U0EVIL001>/);
	});
});

describe("readAnswerModal", () => {
	it("選んだ選択肢を、選択肢の順で読む", () => {
		const open = survey();
		const modal = answerModal({ survey: open, previous: null });
		expect(readAnswerModal(open, submitted(modal, {}, ["2", "0"]))).toEqual({
			kind: "answer",
			answer: { choices: ["月", "水"] },
		});
		const single = survey({ answerType: "single" });
		expect(
			readAnswerModal(
				single,
				submitted(answerModal({ survey: single, previous: null }), {
					[SURVEY_CHOICE_FIELD]: "1",
				}),
			),
		).toEqual({ kind: "answer", answer: { choices: ["火"] } });
	});

	it.each([
		["何も選ばない", [], "選択肢から選んで"],
		["選択肢に無い値", ["0", "3"], "選択肢に無い"],
		["数でない値", ["月"], "選択肢に無い"],
	])("%s回答は断る", (_, selected, reason) => {
		const open = survey();
		const modal = answerModal({ survey: open, previous: null });
		expect(readAnswerModal(open, submitted(modal, {}, selected))).toEqual({
			kind: "errors",
			errors: { [SURVEY_CHOICES_FIELD]: expect.stringContaining(reason) },
		});
	});

	it("1 つ選ぶ質問の、選択肢に無い値は断る", () => {
		const single = survey({ answerType: "single" });
		const modal = answerModal({ survey: single, previous: null });
		expect(
			readAnswerModal(single, submitted(modal, { [SURVEY_CHOICE_FIELD]: "9" })),
		).toMatchObject({ kind: "errors" });
	});

	it("空の自由記述は断り、前後の空白を落として読む", () => {
		const text = survey({ answerType: "free_text", options: [] });
		const modal = answerModal({ survey: text, previous: null });
		expect(
			readAnswerModal(text, submitted(modal, { [SURVEY_TEXT_FIELD]: "  \n " })),
		).toEqual({
			kind: "errors",
			errors: { [SURVEY_TEXT_FIELD]: "回答を書いて" },
		});
		expect(
			readAnswerModal(
				text,
				submitted(modal, { [SURVEY_TEXT_FIELD]: " 木曜 " }),
			),
		).toEqual({ kind: "answer", answer: { text: "木曜" } });
	});

	it("開いた後に選択肢が変わっていたら、前の位置で読まずに断る", () => {
		const modal = answerModal({ survey: survey(), previous: null });
		expect(
			readAnswerModal(
				survey({ options: ["火", "水", "木"] }),
				submitted(modal, {}, ["0"]),
			),
		).toEqual({
			kind: "errors",
			errors: { [SURVEY_CHOICES_FIELD]: expect.stringContaining("開き直して") },
		});
	});

	it("記録されなかった回答の理由を、答えた欄に出す", () => {
		expect(answerRefusal({ kind: "not_target" }, survey(), "ja")).toEqual({
			[SURVEY_CHOICES_FIELD]: expect.stringContaining("宛先に入っていない"),
		});
		expect(
			answerRefusal(
				{ kind: "recorded", answer: previous({ choices: ["月"] }) },
				survey(),
				"ja",
			),
		).toBeNull();
	});
});

describe("withMultiSelects", () => {
	it("印の無い block と、ほかの ID の select はそのまま返す", () => {
		const blocks = [
			{ type: "input", block_id: "aspect", element: { type: "static_select" } },
			{ type: "section" },
		];
		expect(withMultiSelects(blocks, [SURVEY_CHOICES_FIELD])).toEqual(blocks);
	});
});

function memoryState(): StateAdapter {
	const values = new Map<string, unknown>();
	const lock = { threadId: "t", token: "t", expiresAt: Number.MAX_VALUE };
	return {
		connect: async () => {},
		disconnect: async () => {},
		get: async (key: string) => values.get(key) ?? null,
		set: async (key: string, value: unknown) => {
			values.set(key, value);
		},
		delete: async (key: string) => {
			values.delete(key);
		},
		acquireLock: async () => lock,
		extendLock: async () => true,
		releaseLock: async () => {},
		isSubscribed: async () => false,
		getList: async () => [],
		appendToList: async () => {},
	} as unknown as StateAdapter;
}

interface SentView {
	callback_id: string;
	private_metadata?: string;
	blocks: {
		block_id?: string;
		element?: {
			type: string;
			options?: { value: string }[];
			initial_options?: { value: string }[];
		};
	}[];
}

/** The Slack adapter of the agent in a Chat SDK `Chat`, over a fake Web API; `views` are the views it sent. */
async function slackChat() {
	const views: SentView[] = [];
	const adapter = new FileInputSlackAdapter(
		{
			botToken: "xoxb-test",
			signingSecret: SIGNING_SECRET,
			apiUrl: "http://127.0.0.1:1/",
			webClientOptions: {
				adapter: async (config) => {
					const view = new URLSearchParams(String(config.data ?? "")).get(
						"view",
					);
					if (view !== null) {
						views.push(JSON.parse(view));
					}
					return {
						data: {
							ok: true,
							view: { id: "V1" },
							user_id: "UBOT00001",
							bot_id: "BBOT00001",
							team_id: "T1",
							user: "agent",
						},
						status: 200,
						statusText: "",
						headers: {},
						config,
						request: { path: "/api" },
					};
				},
			},
		},
		{
			files: [UPLOAD_FIELD],
			with: [UPLOAD_ROLE_FIELD],
			multiple: [SURVEY_CHOICES_FIELD],
		},
	);
	const chat = new Chat({
		userName: "agent",
		adapters: { slack: adapter },
		state: memoryState(),
		logger: "silent",
	});
	await chat.initialize();
	const tasks: Promise<unknown>[] = [];
	const submit = async (view: SentView, selected: { value: string }[]) => {
		const body = new URLSearchParams({
			payload: JSON.stringify({
				type: "view_submission",
				team: { id: "T1", domain: "example" },
				user: {
					id: "UAKI00001",
					username: "aki",
					name: "aki",
					team_id: "T1",
				},
				api_app_id: "A1",
				token: "token",
				trigger_id: "trigger",
				view: {
					id: "V1",
					team_id: "T1",
					type: "modal",
					callback_id: view.callback_id,
					private_metadata: view.private_metadata ?? "",
					blocks: view.blocks,
					state: {
						values: {
							[SURVEY_CHOICES_FIELD]: {
								[SURVEY_CHOICES_FIELD]: {
									type: "multi_static_select",
									selected_options: selected,
								},
							},
						},
					},
				},
			}),
		}).toString();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const signature = `v0=${createHmac("sha256", SIGNING_SECRET)
			.update(`v0:${timestamp}:${body}`)
			.digest("hex")}`;
		const response = await chat.webhooks.slack(
			new Request("https://agent.example.com/webhooks/slack", {
				method: "POST",
				body,
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					"X-Slack-Request-Timestamp": timestamp,
					"X-Slack-Signature": signature,
				},
			}),
			{ waitUntil: (task) => tasks.push(task) },
		);
		await Promise.all(tasks);
		return response;
	};
	return { adapter, chat, views, submit };
}

describe("Slack の複数選ぶ欄", () => {
	it("前の回答を選んだ状態の、複数選べる select で開く", async () => {
		const t = await slackChat();
		await t.adapter.openModal(
			"trigger",
			answerModal({
				survey: survey(),
				previous: previous({ choices: ["月", "水"] }),
			}),
		);
		const field = t.views
			.at(-1)
			?.blocks.find(({ block_id }) => block_id === SURVEY_CHOICES_FIELD);
		expect(field?.element?.type).toBe("multi_static_select");
		expect(field?.element?.options?.map(({ value }) => value)).toEqual([
			"0",
			"1",
			"2",
		]);
		expect(field?.element?.initial_options?.map(({ value }) => value)).toEqual([
			"0",
			"2",
		]);
		expect(field?.element).not.toHaveProperty("initial_option");
	});

	it("送信された複数の選択を、Chat SDK を通った後に読める", async () => {
		const t = await slackChat();
		const open = survey();
		await t.adapter.openModal(
			"trigger",
			answerModal({ survey: open, previous: null }),
		);
		const view = t.views.at(-1);
		if (view === undefined) {
			throw new Error("no view was opened");
		}
		const read: unknown[] = [];
		t.chat.onModalSubmit(SURVEY_ANSWER_MODAL, async (event) => {
			read.push(readAnswerModal(open, event));
			return undefined;
		});
		const options = view.blocks.find(
			({ block_id }) => block_id === SURVEY_CHOICES_FIELD,
		)?.element?.options;
		const response = await t.submit(view, [
			options?.[1] ?? { value: "" },
			options?.[2] ?? { value: "" },
		]);
		expect(response.status).toBe(200);
		expect(read).toEqual([
			{ kind: "answer", answer: { choices: ["火", "水"] } },
		]);
	});
});
