import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import type { Lookup, SlackGroup, SlackPerson } from "../../people/slack";
import { StoreSurveyDesk } from "../../surveys/desk";
import { D1SurveyStore } from "../../surveys/store";
import type {
	SurveyAudience,
	SurveyPost,
	SurveyPoster,
} from "../../surveys/types";
import type { ChatUser, ToolContext } from "../../types";
import { type SurveyInput, type SurveyOutput, surveyTool } from "./survey";
import { surveyWords } from "./survey-messages";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(year: number, month: number, day: number, hour = 0, minute = 0) {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

// Monday, December 14, 2026, 10:00 JST.
const NOW = jst(2026, 12, 14, 10);
const THREAD = "slack:C1:1700000000.000001";
const alice: ChatUser = { platform: "slack", userId: "UALICE00" };
const words = surveyWords("ja");

const design: SlackGroup = {
	groupId: "SDESIGN0",
	name: "デザインチーム",
	handle: "design",
	description: null,
	members: ["UTANAKA0", "USATO000", "UBOB0000"],
	excludedMembers: false,
	membersIncomplete: false,
};

const bob: SlackPerson = {
	userId: "UBOB0000",
	displayName: "bob",
	realName: "Bob Smith",
	username: "bob",
	title: null,
	guest: false,
};

const NAMES: Record<string, string> = {
	UTANAKA0: "田中 健",
	USATO000: "佐藤 花子",
	UBOB0000: "Bob Smith",
};

async function namesOf(ids: readonly string[]): Promise<Map<string, string>> {
	return new Map(
		ids.flatMap((id) => {
			const name = NAMES[id];
			return name === undefined ? [] : [[id, name] as const];
		}),
	);
}

/** A {@link SurveyPoster} that records what it posts, and fails the methods in `failing`. */
class FakePoster implements SurveyPoster {
	readonly posted: (keyof SurveyPoster)[] = [];
	readonly failing = new Set<keyof SurveyPoster>();
	#posts = 0;

	#record(method: keyof SurveyPoster): SurveyPost {
		this.posted.push(method);
		if (this.failing.has(method)) {
			throw new Error(`${method} failed`);
		}
		this.#posts++;
		return {
			messageId: `1700000000.10${this.#posts}`,
			threadId: `slack:C1:1700000000.10${this.#posts}`,
		};
	}

	count(method: keyof SurveyPoster): number {
		return this.posted.filter((each) => each === method).length;
	}

	postConfirmation = async () => this.#record("postConfirmation");
	updateConfirmation = async () => {
		this.#record("updateConfirmation");
	};
	postQuestion = async () => this.#record("postQuestion");
	updateQuestion = async () => {
		this.#record("updateQuestion");
	};
	postReminder = async () => this.#record("postReminder");
	postResults = async () => this.#record("postResults");
	postAdditionConfirmation = async () =>
		this.#record("postAdditionConfirmation");
	postAddition = async () => this.#record("postAddition");
	postNotice = async () => this.#record("postNotice");
}

let clock: number;
let store: D1SurveyStore;
let poster: FakePoster;
let desk: StoreSurveyDesk;

beforeEach(() => {
	clock = NOW;
	store = new D1SurveyStore(fakeD1().db, () => clock);
	poster = new FakePoster();
	const audience: SurveyAudience = {
		members: async (recipient) => ({
			members:
				recipient.kind === "usergroup" && recipient.id === design.groupId
					? design.members
					: recipient.kind === "user"
						? [recipient.id]
						: [],
			whole: true,
		}),
		channelMembers: async () => ({
			members: [alice.userId, ...design.members],
			complete: true,
		}),
	};
	desk = new StoreSurveyDesk({
		store,
		poster,
		names: { names: namesOf },
		audience,
		isAdmin: async () => false,
		now: () => clock,
	});
});

const notFound = () => ({
	status: "not_found" as const,
	near: [],
	truncated: false,
});

function run(input: SurveyInput): Promise<SurveyOutput> {
	const tool = surveyTool({
		desk,
		surveys: store,
		people: {
			findGroup: async (query): Promise<Lookup<SlackGroup>> =>
				query.name === design.name
					? { status: "found", found: design }
					: notFound(),
			findPerson: async (query): Promise<Lookup<SlackPerson>> =>
				query.name === "bob" ? { status: "found", found: bob } : notFound(),
			findChannel: async () => notFound(),
		},
		names: { names: namesOf },
		check: async () => ({ ok: true }),
		now: () => clock,
	});
	return tool.run(input, {
		threadId: THREAD,
		user: alice,
		locale: "ja",
		timeZone: "Asia/Tokyo",
	} as unknown as ToolContext);
}

/** Has the tool draft a question to デザインチーム and sends it with the desk, as the 送る button does. */
async function sent(input: Partial<SurveyInput> = {}): Promise<number> {
	const output = await run({
		operation: "create",
		to: [{ name: design.name }],
		question: "来週の出社日は？",
		answer_type: "single",
		options: ["月", "水"],
		deadline: "2026-12-18",
		...input,
	});
	if (output.status !== "drafted") {
		throw new Error(`not drafted: ${JSON.stringify(output)}`);
	}
	const outcome = await desk.send({ id: output.survey_id, by: alice });
	expect(outcome.kind).toBe("done");
	return output.survey_id;
}

function answer(id: number, userId: string, choice: string) {
	return desk.answer({
		id,
		by: { platform: "slack", userId },
		answer: { choices: [choice] },
	});
}

describe("集計のみの質問の状況", () => {
	it("回答の件数・選択肢ごとの件数・未回答の人を返し、誰が何と答えたかは返さない", async () => {
		const id = await sent({ visibility: "aggregate" });
		await answer(id, "UTANAKA0", "月");
		await answer(id, "UBOB0000", "水");

		const output = await run({ operation: "status" });

		expect(output).toMatchObject({
			status: "report",
			survey: {
				survey_id: id,
				asked: 3,
				answered: 2,
				not_answered: ["佐藤 花子"],
				not_answered_more: 0,
				counts: [
					{ option: "月", count: 1 },
					{ option: "水", count: 1 },
				],
			},
		});
		expect(output).not.toHaveProperty("survey.answers");
		const text = JSON.stringify(output);
		expect(text).not.toContain("田中");
		expect(text).not.toContain("Bob");
	});
});

describe("集計のみの質問を会話で締める", () => {
	it("集計を投稿して回答を消した後は、件数を 0 と言わず、投稿した集計にあると返す", async () => {
		const id = await sent({ visibility: "aggregate" });
		await answer(id, "UTANAKA0", "月");
		await answer(id, "UBOB0000", "水");

		const closed = await run({ operation: "close" });
		const after = await run({ operation: "status" });

		expect(poster.count("postResults")).toBe(1);
		expect(closed).toMatchObject({
			status: "closed",
			survey: {
				survey_id: id,
				status: "締め切り済み",
				results_posted: words.countsInResults,
			},
		});
		expect(after).toMatchObject({
			status: "report",
			survey: { survey_id: id, results_posted: words.countsInResults },
		});
		for (const output of [closed, after]) {
			const survey = (output as { survey: object }).survey;
			expect(survey).not.toHaveProperty("answered");
			expect(survey).not.toHaveProperty("not_answered");
			expect(survey).not.toHaveProperty("counts");
		}
	});

	it("集計を投稿できず回答が残っていれば、件数を返す", async () => {
		const id = await sent({ visibility: "aggregate" });
		await answer(id, "UTANAKA0", "月");
		await answer(id, "UBOB0000", "水");
		poster.failing.add("postResults");

		const closed = await run({ operation: "close" });

		expect(closed).toMatchObject({
			status: "closed",
			survey: {
				survey_id: id,
				answered: 2,
				not_answered: ["佐藤 花子"],
				counts: [
					{ option: "月", count: 1 },
					{ option: "水", count: 1 },
				],
			},
		});
		expect(closed).not.toHaveProperty("survey.results_posted");
	});
});

describe("送った質問の締め切りを変える", () => {
	it("催促が出た後に締め切りを変えても、2 回目の催促を出さない", async () => {
		const id = await sent();
		const reminder = (await store.find(id))?.remindAt;
		if (reminder === null || reminder === undefined) {
			throw new Error("no reminder was set");
		}
		clock = reminder;
		expect(await desk.remind(id)).toBe(true);

		const output = await run({
			operation: "revise",
			deadline: "2026-12-21T09:00",
		});

		expect(output).toMatchObject({ status: "revised", survey_id: id });
		const revised = await store.find(id);
		expect(revised?.deadlineAt).toBe(jst(2026, 12, 21, 9));
		expect(revised?.remindedAt).not.toBeNull();
		expect(await desk.remind(id)).toBe(false);
		expect(poster.count("postReminder")).toBe(1);
	});

	it("まだ催促していなければ、催促を営業時間に置き直す", async () => {
		const id = await sent();

		await run({ operation: "revise", deadline: "2026-12-17T09:00" });

		// Not 06:00 on Thursday, 3 hours before the new deadline, which is outside business hours.
		expect((await store.find(id))?.remindAt).toBe(jst(2026, 12, 16, 9));
	});
});
