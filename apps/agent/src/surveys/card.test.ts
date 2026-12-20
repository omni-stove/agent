import { describe, expect, it } from "vitest";
import type { SlackMembers } from "../people/slack";
import {
	additionMessage,
	confirmationCard,
	formatSurveyTime,
	inertText,
	parseSurveyAction,
	questionCard,
	questionMentions,
	reminderMessage,
	resultsMessages,
	SURVEY_ANSWER_ACTION,
	SURVEY_DISCARD_ACTION,
	SURVEY_SEND_ACTION,
} from "./card";
import type {
	Survey,
	SurveyAnswer,
	SurveyConfirmationInput,
	SurveyRecipient,
	SurveyTarget,
} from "./types";

// Friday 2026-12-25 18:00 JST.
const DEADLINE = Date.UTC(2026, 11, 25, 9, 0);

function survey(overrides: Partial<Survey> = {}): Survey {
	return {
		id: 7,
		requester: { platform: "slack", userId: "UREQ00001" },
		threadId: "slack:CASK00001:1700000000.000100",
		confirmationMessageId: null,
		channelId: "CPOST0001",
		questionPost: null,
		question: "来週の出社日は？",
		answerType: "multiple",
		options: ["月", "火", "水"],
		visibility: "named",
		deadlineAt: DEADLINE,
		remindAt: null,
		remindedAt: null,
		locale: "ja",
		timeZone: "Asia/Tokyo",
		status: "pending",
		lease: null,
		createdAt: 0,
		updatedAt: 0,
		sentAt: null,
		endedAt: null,
		...overrides,
	};
}

const GROUP: SurveyRecipient = { kind: "usergroup", id: "SDESIGN01" };
const BOB: SurveyRecipient = { kind: "user", id: "UBOB00001" };

function target(
	userId: string,
	via: SurveyRecipient | null = GROUP,
	removedAt: number | null = null,
): SurveyTarget {
	return { surveyId: 7, userId, via, notifiedAt: null, removedAt };
}

function answer(
	userId: string,
	value: { choices: string[] } | { text: string },
): SurveyAnswer {
	return {
		surveyId: 7,
		userId,
		choices: "choices" in value ? value.choices : null,
		text: "text" in value ? value.text : null,
		answeredAt: 0,
	};
}

const NAMES = new Map([
	["UREQ00001", "依頼 花子"],
	["UAKI00001", "秋山 亜紀"],
	["UKEN00001", "田中 健"],
	["UBOB00001", "Bob"],
	["USATO0001", "佐藤 次郎"],
]);

function confirmation(
	overrides: Partial<SurveyConfirmationInput> = {},
): SurveyConfirmationInput {
	return {
		survey: survey(),
		recipients: [GROUP, BOB],
		targets: [
			target("UAKI00001"),
			target("UKEN00001"),
			target("UBOB00001", BOB),
		],
		names: NAMES,
		usernames: new Map([
			["UKEN00001", "tanaka"],
			["UBOB00001", "bob"],
		]),
		groups: new Map([["SDESIGN01", { name: "デザインチーム", members: 2 }]]),
		excluded: ["USATO0001"],
		outsideChannel: [],
		...overrides,
	};
}

/** Every piece of text in `value` that Slack would turn into a notification of someone. */
function notifyingMentions(value: unknown): string[] {
	const text = JSON.stringify(value);
	return [
		...text.matchAll(/<@[^>]*>|<!(?:subteam|channel|here|everyone)[^>]*>/g),
		...text.matchAll(/@(?:channel|here|everyone)\b/g),
	].map(([match]) => match);
}

describe("confirmationCard", () => {
	it("宛先をメンションにせず、グループは名前と人数、人は氏名とユーザー名で書く", () => {
		const card = confirmationCard(confirmation());
		const text = JSON.stringify(card);
		expect(notifyingMentions(card)).toEqual([]);
		expect(text).toContain("デザインチーム（2 人）");
		expect(text).toContain("Bob（bob）");
		expect(text).toContain("対象者は 3 人");
		expect(text).toContain("外した人: 佐藤 次郎");
		expect(text).toContain("<#CPOST0001>");
		expect(text).toContain("12/25（金）18:00");
		expect(text).toContain("名前つき");
		expect(text).toContain("このスレッドに返信");
		expect(text).toContain(SURVEY_SEND_ACTION);
		expect(text).toContain(SURVEY_DISCARD_ACTION);
	});

	it("名前・質問・選択肢に紛れ込んだメンションも、通知されない文字にする", () => {
		const card = confirmationCard(
			confirmation({
				survey: survey({
					question: "<!channel> <@U0EVIL001> の都合は？ @here",
					options: ["<!subteam^S0EVIL01|@all>", "<!here>", "@everyone"],
				}),
				names: new Map([
					["UAKI00001", "<@U0EVIL002>"],
					["UBOB00001", "<!everyone>"],
					["USATO0001", "@channel"],
				]),
				usernames: new Map([["UBOB00001", "<!subteam^S0EVIL02>"]]),
				groups: new Map([
					["SDESIGN01", { name: "<!subteam^SDESIGN01|@design>", members: 2 }],
				]),
			}),
		);
		expect(notifyingMentions(card)).toEqual([]);
		expect(JSON.stringify(card)).toContain("＜@​U0EVIL001＞");
	});

	it("投稿先にいない人がいると、名前と直し方を出し、［送る］を出さない", () => {
		const card = confirmationCard(
			confirmation({ outsideChannel: ["UKEN00001"] }),
		);
		const text = JSON.stringify(card);
		expect(text).toContain("投稿先のチャンネルにいない人がいる: 田中 健");
		expect(text).toContain("投稿先を変えるか、この人たちを外すか");
		expect(text).not.toContain(SURVEY_SEND_ACTION);
		expect(text).toContain(SURVEY_DISCARD_ACTION);
	});

	it.each([
		["superseded", "差し替えた"],
		["discarded", "やめた"],
		["open", "送った"],
		["closed", "送った"],
		["failed", "送れなかった"],
	] as const)("%s の確認カードは、状態を書いてボタンを消す", (status, said) => {
		const text = JSON.stringify(
			confirmationCard(confirmation({ survey: survey({ status }) })),
		);
		expect(text).toContain(said);
		expect(text).not.toContain(SURVEY_SEND_ACTION);
		expect(text).not.toContain(SURVEY_DISCARD_ACTION);
		expect(text).not.toContain("このスレッドに返信");
	});

	it("英語でも組み立てる", () => {
		const text = JSON.stringify(
			confirmationCard(confirmation({ survey: survey({ locale: "en" }) })),
		);
		expect(text).toContain("Send this question?");
		expect(text).toContain("Fri, Dec 25, 18:00 JST");
		expect(text).toContain("デザインチーム (2 people)");
	});
});

describe("questionMentions", () => {
	const members = (
		ids: string[],
		overrides: Partial<SlackMembers> = {},
	): Map<string, SlackMembers> =>
		new Map([
			[
				GROUP.id,
				{
					members: ids,
					excludedMembers: false,
					membersIncomplete: false,
					...overrides,
				},
			],
		]);
	const targets = [
		target("UAKI00001"),
		target("UKEN00001"),
		target("UBOB00001", BOB),
	];

	it("グループの全員に聞くときは、グループをメンションし、残りの人を 1 人ずつ足す", () => {
		expect(
			questionMentions({
				recipients: [GROUP, BOB],
				targets,
				groups: members(["UAKI00001", "UKEN00001"]),
			}),
		).toEqual([GROUP, BOB]);
	});

	it("外した人がいると、グループではなく対象者を 1 人ずつメンションする", () => {
		expect(
			questionMentions({
				recipients: [GROUP, BOB],
				targets,
				groups: members(["UAKI00001", "UKEN00001", "USATO0001"]),
			}),
		).toEqual([
			{ kind: "user", id: "UAKI00001" },
			{ kind: "user", id: "UKEN00001" },
			BOB,
		]);
	});

	it("送った後に外した人がいても、1 人ずつメンションする", () => {
		expect(
			questionMentions({
				recipients: [GROUP],
				targets: [target("UAKI00001"), target("UKEN00001", GROUP, 1)],
				groups: members(["UAKI00001", "UKEN00001"]),
			}),
		).toEqual([{ kind: "user", id: "UAKI00001" }]);
	});

	it.each([
		["除いたメンバー（ゲストなど）がいる", { excludedMembers: true }],
		["メンバーを読み切れていない", { membersIncomplete: true }],
	])("グループに%sときも、1 人ずつメンションする", (_, overrides) => {
		expect(
			questionMentions({
				recipients: [GROUP],
				targets: [target("UAKI00001"), target("UKEN00001")],
				groups: members(["UAKI00001", "UKEN00001"], overrides),
			}),
		).toEqual([
			{ kind: "user", id: "UAKI00001" },
			{ kind: "user", id: "UKEN00001" },
		]);
	});

	it("チャンネルそのものはメンションしない", () => {
		const channel: SurveyRecipient = { kind: "channel", id: "CDESIGN01" };
		expect(
			questionMentions({
				recipients: [channel],
				targets: [target("UAKI00001", channel)],
				groups: new Map(),
			}),
		).toEqual([{ kind: "user", id: "UAKI00001" }]);
	});
});

describe("questionCard", () => {
	const input = (status: Survey["status"], mentions: SurveyRecipient[]) => ({
		survey: survey({ status }),
		recipients: [GROUP],
		targets: [target("UAKI00001"), target("UKEN00001"), target("UBOB00001")],
		names: NAMES,
		mentions,
		answers: [
			answer("UAKI00001", { choices: ["月"] }),
			answer("UKEN00001", { choices: ["火"] }),
			answer("UOTHER001", { choices: ["火"] }),
		],
	});

	it("宛先のメンション、頼んだ人、締め切り、人数と［回答する］を出す", () => {
		const text = JSON.stringify(questionCard(input("open", [GROUP])));
		expect(text).toContain("<!subteam^SDESIGN01> へ");
		expect(text).toContain("頼んだ人: 依頼 花子");
		expect(text).not.toContain("<@UREQ00001>");
		expect(text).toContain("締め切り: 12/25（金）18:00");
		expect(text).toContain("3 人中 2 人が回答");
		expect(text).toContain(SURVEY_ANSWER_ACTION);
	});

	it("外した人がいれば、対象者を 1 人ずつメンションする", () => {
		const mentions = questionMentions({
			recipients: [GROUP],
			targets: [target("UAKI00001"), target("UKEN00001")],
			groups: new Map([
				[
					GROUP.id,
					{
						members: ["UAKI00001", "UKEN00001", "USATO0001"],
						excludedMembers: false,
						membersIncomplete: false,
					},
				],
			]),
		});
		const text = JSON.stringify(questionCard(input("open", mentions)));
		expect(text).toContain("<@UAKI00001> <@UKEN00001> へ");
		expect(text).not.toContain("subteam");
	});

	it("質問に紛れ込んだメンションは通知されない文字にする", () => {
		const card = questionCard({
			...input("open", []),
			survey: survey({ status: "open", question: "<!channel> いつ？" }),
		});
		expect(notifyingMentions(card)).toEqual([]);
	});

	it.each([
		["closed", "締め切った"],
		["cancelled", "取り消された"],
	] as const)("%s の後はボタンを消す", (status, said) => {
		const text = JSON.stringify(questionCard(input(status, [GROUP])));
		expect(text).toContain(said);
		expect(text).not.toContain(SURVEY_ANSWER_ACTION);
	});
});

describe("催促と足した人への知らせ", () => {
	it("対象の人だけをメンションする", () => {
		const reminder = reminderMessage({
			survey: survey({ question: "<!here> 出社日は？" }),
			userIds: ["UKEN00001"],
		});
		expect(notifyingMentions(reminder)).toEqual(["<@UKEN00001>"]);
		expect(reminder).toContain("12/25（金）18:00");
		const added = additionMessage({
			survey: survey(),
			userIds: ["UBOB00001", "USATO0001"],
		});
		expect(notifyingMentions(added)).toEqual(["<@UBOB00001>", "<@USATO0001>"]);
	});
});

describe("resultsMessages", () => {
	const targets = [
		target("UAKI00001"),
		target("UKEN00001"),
		target("UBOB00001"),
		target("USATO0001", GROUP, 1),
	];

	it("名前つきなら、選択肢ごとに人数と名前、答えていない人を出し、頼んだ人だけをメンションする", () => {
		const [text, ...rest] = resultsMessages({
			survey: survey({ status: "closed" }),
			recipients: [GROUP],
			targets,
			names: NAMES,
			answers: [
				answer("UAKI00001", { choices: ["月", "水"] }),
				answer("UKEN00001", { choices: ["月"] }),
				answer("USATO0001", { choices: ["火"] }),
			],
		});
		expect(rest).toEqual([]);
		expect(notifyingMentions(text)).toEqual(["<@UREQ00001>"]);
		expect(text).toContain("3 人中 2 人が回答");
		expect(text).toContain("• 月: 2 人（秋山 亜紀、田中 健）");
		expect(text).toContain("• 火: 0 人");
		expect(text).toContain("• 水: 1 人（秋山 亜紀）");
		expect(text).toContain("答えていない人（1 人）: Bob");
		expect(text).not.toContain("佐藤");
	});

	it("名前つきの自由記述は、名前と回答を並べる", () => {
		const [text] = resultsMessages({
			survey: survey({ answerType: "free_text", options: [] }),
			recipients: [GROUP],
			targets,
			names: NAMES,
			answers: [answer("UKEN00001", { text: "木曜 <@U0EVIL001>" })],
		});
		expect(text).toContain("• 田中 健: 木曜 ＜@​U0EVIL001＞");
		expect(notifyingMentions(text)).toEqual(["<@UREQ00001>"]);
	});

	it("集計だけなら、誰が何と答えたかが出ず、自由記述の並びからも人が分からない", () => {
		const answers = [
			answer("UAKI00001", { text: "秋山の回答" }),
			answer("UKEN00001", { text: "あいう" }),
			answer("UBOB00001", { text: "Bob の回答" }),
		];
		const results = (ordered: SurveyAnswer[], order: SurveyTarget[]) =>
			resultsMessages({
				survey: survey({
					answerType: "free_text",
					options: [],
					visibility: "aggregate",
				}),
				recipients: [GROUP],
				targets: order,
				names: NAMES,
				answers: ordered,
			}).join("\n");
		const text = results(answers, targets);
		for (const name of ["秋山 亜紀", "田中 健", "Bob"]) {
			expect(text).not.toContain(`${name}:`);
		}
		expect(text).toContain("全員が答えた");
		expect(text).toContain("• Bob の回答\n• あいう\n• 秋山の回答");
		expect(results([...answers].reverse(), [...targets].reverse())).toBe(text);
	});

	it("集計だけの選択肢は、人数だけを出す", () => {
		const [text] = resultsMessages({
			survey: survey({ visibility: "aggregate" }),
			recipients: [GROUP],
			targets,
			names: NAMES,
			answers: [
				answer("UAKI00001", { choices: ["月"] }),
				answer("UKEN00001", { choices: ["月", "火"] }),
			],
		});
		expect(text).toContain("• 月: 2 人\n• 火: 1 人\n• 水: 0 人");
		expect(text).not.toContain("秋山");
		expect(text).not.toContain("田中");
		expect(text).toContain("答えていない人（1 人）: Bob");
	});

	it("1 つの投稿に入らないときは分け、メンションは最初の投稿だけにする", () => {
		const many = Array.from({ length: 40 }, (_, index) =>
			target(`UPERSON${String(index).padStart(3, "0")}`),
		);
		const parts = resultsMessages({
			survey: survey({ answerType: "free_text", options: [] }),
			recipients: [GROUP],
			targets: many,
			names: new Map(),
			answers: many.map(({ userId }) =>
				answer(userId, { text: "長い回答。".repeat(40) }),
			),
		});
		expect(parts.length).toBeGreaterThan(1);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(3000);
		}
		expect(parts.flatMap(notifyingMentions)).toEqual(["<@UREQ00001>"]);
		expect(parts.join("\n")).toContain("UPERSON039");
	});
});

describe("parseSurveyAction", () => {
	it("カードのボタンを読み、ほかのボタンと壊れた値は読まない", () => {
		expect(parseSurveyAction(SURVEY_SEND_ACTION, '{"surveyId":7}')).toEqual({
			kind: "send",
			surveyId: 7,
		});
		expect(parseSurveyAction(SURVEY_ANSWER_ACTION, '{"surveyId":7}')).toEqual({
			kind: "answer",
			surveyId: 7,
		});
		expect(parseSurveyAction("survey:toString", '{"surveyId":7}')).toBeNull();
		expect(parseSurveyAction("question:option", '{"surveyId":7}')).toBeNull();
		expect(parseSurveyAction(SURVEY_SEND_ACTION, "{")).toBeNull();
		expect(
			parseSurveyAction(SURVEY_SEND_ACTION, '{"surveyId":"7"}'),
		).toBeNull();
	});
});

describe("inertText と formatSurveyTime", () => {
	it("メンションの記法と裸の @ を、通知されない文字にする", () => {
		expect(notifyingMentions(inertText("<@U1> <!here> @channel"))).toEqual([]);
	});

	it("締め切りを JST で書く", () => {
		expect(formatSurveyTime(DEADLINE, "ja", "Asia/Tokyo")).toBe(
			"12/25（金）18:00",
		);
		expect(formatSurveyTime(DEADLINE, "ja", "America/New_York")).toBe(
			"12/25（金）04:00（America/New_York）",
		);
	});
});
