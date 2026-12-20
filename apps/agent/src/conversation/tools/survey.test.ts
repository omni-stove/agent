import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import type {
	Lookup,
	NameQuery,
	SlackChannel,
	SlackGroup,
	SlackMembers,
	SlackPerson,
} from "../../people/slack";
import type { RelayChannelVerdict } from "../../relays/channels";
import { D1SurveyStore } from "../../surveys/store";
import type {
	NewSurvey,
	Survey,
	SurveyAnswer,
	SurveyOperationOutcome,
	SurveyRevision,
	SurveyStatusReport,
} from "../../surveys/types";
import type { ChatUser, ToolContext } from "../../types";
import { postedRejection } from "../posted-error.test-helper";
import {
	defaultDeadline,
	plainText,
	type SurveyInput,
	type SurveyOutput,
	type SurveyToolDeps,
	surveyTool,
} from "./survey";
import { surveyWords } from "./survey-messages";

// Friday, December 18, 2026, 10:00 JST.
const NOW = Date.parse("2026-12-18T10:00+09:00");
const HOUR = 60 * 60 * 1000;
const THREAD = "slack:C1:1700000000.000001";
const alice: ChatUser = { platform: "slack", userId: "UALICE00" };
const words = surveyWords("ja");

const design: SlackGroup = {
	groupId: "SDESIGN0",
	name: "デザインチーム",
	handle: "design",
	description: "デザインの人たち",
	members: ["UTANAKA0", "USATO000", "UBOB0000"],
	excludedMembers: false,
	membersIncomplete: false,
};

const bob: SlackPerson = {
	userId: "UBOB0000",
	displayName: "bob",
	realName: "Bob Smith",
	username: "bob",
	title: "Designer",
	guest: false,
};

const yamada: SlackPerson = {
	userId: "UYAMADA0",
	displayName: "yamada",
	realName: "山田 太郎",
	username: "yamada",
	title: null,
	guest: false,
};

const tanaka1: SlackPerson = {
	userId: "UTANAKA0",
	displayName: "@tanaka",
	realName: "田中 健",
	username: "tanaka",
	title: "<!channel> デザイナー",
	guest: false,
};

const tanaka2: SlackPerson = {
	userId: "UTANAKA9",
	displayName: "tanaka.m",
	realName: "田中 美咲",
	username: "tanaka.m",
	title: "営業",
	guest: false,
};

type GroupLookup = Lookup<SlackGroup>;
type PersonLookup = Lookup<SlackPerson>;
type ChannelLookup = Lookup<SlackChannel & SlackMembers, SlackChannel>;

const notFound = () => ({
	status: "not_found" as const,
	near: [],
	truncated: false,
});

let fakes: ReturnType<typeof build>;
let groups: Map<string, GroupLookup>;
let people: Map<string, PersonLookup>;
let channels: Map<string, ChannelLookup>;
let verdict: RelayChannelVerdict;
let reports: Map<number, SurveyStatusReport>;

beforeEach(() => {
	groups = new Map<string, GroupLookup>([
		["デザインチーム", { status: "found", found: design }],
		["SDESIGN0", { status: "found", found: design }],
	]);
	people = new Map<string, PersonLookup>([
		["bob", { status: "found", found: bob }],
		["UBOB0000", { status: "found", found: bob }],
		["山田", { status: "found", found: yamada }],
		[
			"田中",
			{
				status: "candidates",
				candidates: [tanaka1, tanaka2],
				more: false,
				truncated: false,
			},
		],
	]);
	channels = new Map();
	verdict = { ok: true };
	reports = new Map();
	fakes = build();
});

function build() {
	const store = new D1SurveyStore(fakeD1().db, () => NOW);
	const done = async (input: NewSurvey): Promise<SurveyOperationOutcome> => ({
		kind: "done",
		survey: await store.create(input),
	});
	const draft = vi.fn(done);
	const replace = vi.fn(
		async (input: { id: number; by: ChatUser; survey: NewSurvey }) => {
			await store.advance({ id: input.id, from: "pending", to: "superseded" });
			return done(input.survey);
		},
	);
	const moved = async (id: number): Promise<SurveyOperationOutcome> => {
		const survey = await store.find(id);
		return survey === null ? { kind: "not_found" } : { kind: "done", survey };
	};
	const revise = vi.fn(
		async (input: { id: number; by: ChatUser; revision: SurveyRevision }) =>
			moved(input.id),
	);
	const discard = vi.fn(async (input: { id: number; by: ChatUser }) =>
		moved(input.id),
	);
	const cancel = vi.fn(async (input: { id: number; by: ChatUser }) =>
		moved(input.id),
	);
	const close = vi.fn(async (input: { id: number; by: ChatUser | null }) =>
		moved(input.id),
	);
	const status = vi.fn(
		async (input: { id: number; by: ChatUser }) =>
			reports.get(input.id) ?? null,
	);
	const findGroup = vi.fn(
		async (query: NameQuery): Promise<GroupLookup> =>
			groups.get(query.name) ?? notFound(),
	);
	const findPerson = vi.fn(
		async (query: NameQuery): Promise<PersonLookup> =>
			people.get(query.name) ?? notFound(),
	);
	const findChannel = vi.fn(
		async (query: NameQuery): Promise<ChannelLookup> =>
			channels.get(query.name) ?? notFound(),
	);
	const check = vi.fn(async () => verdict);
	const deps: SurveyToolDeps = {
		desk: { draft, replace, revise, discard, cancel, close, status },
		surveys: store,
		people: { findGroup, findPerson, findChannel },
		names: {
			names: async (ids) =>
				new Map(
					ids.flatMap((id) => {
						const name = NAMES[id];
						return name === undefined ? [] : [[id, name] as const];
					}),
				),
		},
		check,
		now: () => NOW,
	};
	return {
		deps,
		store,
		draft,
		replace,
		revise,
		discard,
		cancel,
		close,
		status,
		findGroup,
		findPerson,
		findChannel,
		check,
	};
}

const NAMES: Record<string, string> = {
	UTANAKA0: "<@UTANAKA0|田中 健>",
	USATO000: "佐藤 花子",
	UBOB0000: "@bob",
};

const context = (user: ChatUser = alice) =>
	({
		threadId: THREAD,
		user,
		locale: "ja",
		timeZone: "Asia/Tokyo",
	}) as unknown as ToolContext;

function run(input: Partial<SurveyInput>, user?: ChatUser) {
	return surveyTool(fakes.deps).run(
		{ operation: "create", ...input } as SurveyInput,
		context(user),
	);
}

const asked: Partial<SurveyInput> = {
	to: [{ name: "デザインチーム" }, { name: "bob" }],
	question: "来週の出社日は？",
	answer_type: "multiple",
	options: ["月", "水", "木"],
};

/** Every string in `value`, keys included. */
function strings(value: unknown): string[] {
	if (typeof value === "string") {
		return [value];
	}
	if (Array.isArray(value)) {
		return value.flatMap(strings);
	}
	if (typeof value === "object" && value !== null) {
		return Object.entries(value).flatMap(([key, each]) => [
			key,
			...strings(each),
		]);
	}
	return [];
}

function expectNoMention(output: unknown) {
	for (const text of strings(output)) {
		expect(text).not.toMatch(/<[@!#]/);
		expect(text).not.toContain("@");
	}
}

async function created(input: Partial<SurveyInput> = asked): Promise<Survey> {
	const output = (await run(input)) as SurveyOutput & { survey_id: number };
	const survey = await fakes.store.find(output.survey_id);
	if (survey === null) {
		throw new Error("no survey was created");
	}
	return survey;
}

async function opened(input: Partial<SurveyInput> = asked): Promise<Survey> {
	const { id } = await created(input);
	const sending = await fakes.store.advance({
		id,
		from: "pending",
		to: "sending",
		holdMs: 60_000,
	});
	const open = await fakes.store.advance({
		id,
		from: "sending",
		to: "open",
		lease: sending?.lease?.token,
		questionPost: { messageId: "1.2", threadId: "slack:C1:1.2" },
	});
	if (open === null) {
		throw new Error("the survey was not opened");
	}
	return open;
}

describe("survey の schema", () => {
	it("操作は create・revise・status・close・cancel だけで、送る操作が無い", () => {
		const tool = surveyTool(fakes.deps);
		const properties = tool.inputSchema.properties as Record<
			string,
			{ enum?: string[] }
		>;
		expect(tool.name).toBe("survey");
		expect(properties.operation.enum).toEqual([
			"create",
			"revise",
			"status",
			"close",
			"cancel",
		]);
		expect(JSON.stringify(tool.inputSchema)).not.toMatch(/"send"|"confirm"/);
		expect(fakes.deps.desk).not.toHaveProperty("send");
	});

	it("説明に、聞き返しでメンションを書かないことを書く", () => {
		expect(surveyTool(fakes.deps).description).toContain(
			"never write a mention",
		);
	});

	it("status だけを読むだけの呼び出しとする", () => {
		const tool = surveyTool(fakes.deps);
		const readOnly = tool.readOnly as (input: SurveyInput) => boolean;
		expect(readOnly({ operation: "status" })).toBe(true);
		expect(readOnly({ operation: "create" })).toBe(false);
	});
});

describe("create", () => {
	it("照合できれば、外す人を除いた対象者で確認待ちを作る", async () => {
		const output = await run({
			...asked,
			to: [{ name: "デザインチーム" }, { name: "bob" }, { name: "山田" }],
			exclude: [{ name: "bob" }],
			visibility: "aggregate",
		});

		expect(output).toEqual({
			status: "drafted",
			survey_id: expect.any(Number),
			reply: words.drafted,
		});
		const input = fakes.draft.mock.calls[0][0] as NewSurvey;
		expect(input).toMatchObject({
			requester: alice,
			threadId: THREAD,
			channelId: "C1",
			question: "来週の出社日は？",
			answerType: "multiple",
			options: ["月", "水", "木"],
			visibility: "aggregate",
			locale: "ja",
			timeZone: "Asia/Tokyo",
			recipients: [
				{ kind: "usergroup", id: "SDESIGN0" },
				{ kind: "user", id: "UBOB0000" },
				{ kind: "user", id: "UYAMADA0" },
			],
			targets: [
				{ userId: "UTANAKA0", via: { kind: "usergroup", id: "SDESIGN0" } },
				{ userId: "USATO000", via: { kind: "usergroup", id: "SDESIGN0" } },
				{ userId: "UYAMADA0", via: { kind: "user", id: "UYAMADA0" } },
			],
		});
		expect(fakes.check).toHaveBeenCalledWith({
			platform: "slack",
			channelId: "C1",
		});
	});

	it("締め切りが無ければ次の営業日の 18:00 JST にし、その 3 時間前に催促する", async () => {
		await run(asked);

		const deadline = Date.parse("2026-12-21T18:00+09:00");
		expect(fakes.draft.mock.calls[0][0]).toMatchObject({
			deadlineAt: deadline,
			remindAt: deadline - 3 * HOUR,
		});
	});

	it("次の営業日は休日と年末年始を飛ばす", () => {
		expect(
			defaultDeadline(Date.parse("2026-12-28T12:00+09:00"), "Asia/Tokyo"),
		).toBe(Date.parse("2027-01-04T18:00+09:00"));
	});

	it("日付だけの締め切りは、その日の 18:00 JST にする", async () => {
		await run({ ...asked, deadline: "2026-12-24" });

		expect(fakes.draft.mock.calls[0][0]).toMatchObject({
			deadlineAt: Date.parse("2026-12-24T18:00+09:00"),
		});
	});

	it("過ぎた締め切りと、30 日より先の締め切りを断る", async () => {
		await expect(
			run({ ...asked, deadline: "2026-12-18T09:00" }),
		).rejects.toThrow(words.deadlinePast);
		await expect(run({ ...asked, deadline: "2027-01-18" })).rejects.toThrow(
			words.deadlineTooFar(30),
		);
		expect(fakes.draft).not.toHaveBeenCalled();
	});

	it("選択肢は 2〜20 個で、重なりを断る", async () => {
		await expect(run({ ...asked, options: ["月"] })).rejects.toThrow(
			words.optionsCount(2, 20),
		);
		await expect(
			run({
				...asked,
				options: Array.from({ length: 21 }, (_, i) => `${i}`),
			}),
		).rejects.toThrow(words.optionsCount(2, 20));
		await expect(
			run({ ...asked, options: ["月", "水", " 月 "] }),
		).rejects.toThrow(words.optionsDuplicate("月"));
		await expect(
			run({ ...asked, answer_type: "free_text", options: ["月", "水"] }),
		).rejects.toThrow(words.optionsForFreeText);
		expect(fakes.draft).not.toHaveBeenCalled();
	});

	it("候補が複数あると、確認カードを出さずに候補だけを返す", async () => {
		const output = await run({
			...asked,
			to: [{ name: "デザインチーム" }, { name: "田中", aliases: ["tanaka"] }],
		});

		expect(fakes.draft).not.toHaveBeenCalled();
		expect(fakes.check).not.toHaveBeenCalled();
		expect(output).toEqual({
			status: "ask_recipient",
			missing_recipients: false,
			unresolved: [
				{
					field: "to",
					name: "田中",
					reason: "ambiguous",
					candidates: [
						expect.objectContaining({
							kind: "person",
							id: "UTANAKA0",
							name: "田中 健",
						}),
						expect.objectContaining({
							kind: "person",
							id: "UTANAKA9",
							name: "田中 美咲",
						}),
					],
					more: false,
					list_cut: false,
				},
			],
		});
		expectNoMention(output);
	});

	it("グループと人の両方に同じ名前があると、両方を候補にする", async () => {
		groups.set("bob", { status: "found", found: { ...design, name: "bob" } });

		const output = await run({ ...asked, to: [{ name: "bob" }] });

		expect(fakes.draft).not.toHaveBeenCalled();
		expect(output).toMatchObject({
			status: "ask_recipient",
			unresolved: [
				{
					reason: "ambiguous",
					candidates: [
						expect.objectContaining({ kind: "group", id: "SDESIGN0" }),
						expect.objectContaining({ kind: "person", id: "UBOB0000" }),
					],
				},
			],
		});
	});

	it("見つからない名前と、宛先が無いことを返し、何も出さない", async () => {
		const missing = await run({ ...asked, to: [] });
		expect(missing).toEqual({
			status: "ask_recipient",
			missing_recipients: true,
			unresolved: [],
		});

		people.set("ボブ", {
			status: "not_found",
			near: [bob],
			truncated: true,
		});
		const unknown = await run({ ...asked, to: [{ name: "ボブ" }] });
		expect(unknown).toMatchObject({
			status: "ask_recipient",
			unresolved: [
				{
					name: "ボブ",
					reason: "not_found",
					candidates: [expect.objectContaining({ id: "UBOB0000" })],
					list_cut: true,
				},
			],
		});
		expect(fakes.draft).not.toHaveBeenCalled();
	});

	it("ツールの出力のどこにも、通知になるメンションが無い", async () => {
		const renamed = { ...tanaka2, realName: "<!subteam^SDESIGN0|@design>" };
		people.set("田中", {
			status: "candidates",
			candidates: [tanaka1, renamed],
			more: true,
			truncated: false,
		});
		const ambiguous = await run({
			...asked,
			to: [{ name: "<@UTANAKA0> 田中" }, { name: "田中" }],
		});
		expect(ambiguous).toMatchObject({ status: "ask_recipient" });
		expectNoMention(ambiguous);

		const drafted = await run({
			...asked,
			question: "<!here> @bob 来週は？",
		});
		expectNoMention(drafted);
	});

	it("メンションのつくりを文字にする", () => {
		expect(
			plainText("<!subteam^S1|@design> と <@U1> と <!here> と <#C1|general>"),
		).toBe("＠design と U1 と here と general");
	});

	it("非公開チャンネルが投稿先だと断る", async () => {
		verdict = { ok: false, reason: "private" };

		const reason = await postedRejection(
			run({ ...asked, channel: "<#C0SECRET1>" }),
		);

		expect(reason).toBe(words.channelRefused("private"));
		expect(fakes.check).toHaveBeenCalledWith({
			platform: "slack",
			channelId: "C0SECRET1",
		});
		expect(fakes.draft).not.toHaveBeenCalled();
	});

	it("名前で書いた投稿先は公開チャンネルから探し、複数あれば候補を返す", async () => {
		channels.set("release", {
			status: "found",
			found: {
				channelId: "CRELEASE1",
				name: "release",
				purpose: null,
				members: [],
				excludedMembers: false,
				membersIncomplete: false,
			},
		});
		channels.set("dev", {
			status: "candidates",
			candidates: [
				{ channelId: "CDEV00001", name: "dev-web", purpose: null },
				{ channelId: "CDEV00002", name: "dev-app", purpose: null },
			],
			more: false,
			truncated: false,
		});

		await run({ ...asked, channel: "#release" });
		expect(fakes.draft.mock.calls[0][0]).toMatchObject({
			channelId: "CRELEASE1",
		});

		const output = await run({ ...asked, channel: "dev" });
		expect(output).toMatchObject({
			status: "ask_recipient",
			unresolved: [{ field: "channel", reason: "ambiguous" }],
		});
		expect(fakes.draft).toHaveBeenCalledTimes(1);
	});

	it("グループを読むスコープが無いと、管理者に usergroups:read の追加を頼むよう返す", async () => {
		groups.set("デザインチーム", {
			status: "unreadable",
			reason: { kind: "missing_scope", scope: "usergroups:read" },
		});

		const reason = await postedRejection(run(asked));

		expect(reason).toBe(words.groupScopeMissing);
		expect(reason).toContain("usergroups:read");
		expect(fakes.draft).not.toHaveBeenCalled();
	});

	it("グループのメンバーを全部は読めないときは断る", async () => {
		groups.set("デザインチーム", {
			status: "found",
			found: { ...design, membersIncomplete: true },
		});

		await expect(run(asked)).rejects.toThrow(words.incomplete);
		expect(fakes.draft).not.toHaveBeenCalled();
	});

	it("Slack でなければ断る", async () => {
		const reason = await postedRejection(
			run(asked, { platform: "discord", userId: "1" }),
		);

		expect(reason).toBe(words.slackOnly);
	});
});

describe("revise", () => {
	it("確認待ちで締め切りだけを変えると、ほかの内容を残して確認カードを差し替える", async () => {
		const before = await created({
			...asked,
			exclude: [{ name: "bob" }],
			visibility: "aggregate",
		});
		fakes.findGroup.mockClear();
		fakes.findPerson.mockClear();

		const output = await run({
			operation: "revise",
			deadline: "2026-12-23T12:00",
		});

		expect(output).toEqual({
			status: "redrafted",
			survey_id: expect.any(Number),
			reply: words.redrafted,
		});
		expect(fakes.findGroup).not.toHaveBeenCalled();
		expect(fakes.findPerson).not.toHaveBeenCalled();
		const replaced = fakes.replace.mock.calls[0][0] as {
			id: number;
			survey: NewSurvey;
		};
		expect(replaced.id).toBe(before.id);
		expect(replaced.survey).toEqual({
			requester: alice,
			threadId: THREAD,
			channelId: before.channelId,
			question: before.question,
			answerType: before.answerType,
			options: before.options,
			visibility: "aggregate",
			deadlineAt: Date.parse("2026-12-23T12:00+09:00"),
			remindAt: Date.parse("2026-12-23T09:00+09:00"),
			locale: "ja",
			timeZone: "Asia/Tokyo",
			recipients: [
				{ kind: "usergroup", id: "SDESIGN0" },
				{ kind: "user", id: "UBOB0000" },
			],
			targets: [
				{ userId: "UTANAKA0", via: { kind: "usergroup", id: "SDESIGN0" } },
				{ userId: "USATO000", via: { kind: "usergroup", id: "SDESIGN0" } },
			],
			excluded: ["UBOB0000"],
		});
	});

	it("確認待ちで宛先を変えても、前に外した人は外したままにする", async () => {
		await created({ ...asked, exclude: [{ name: "bob" }] });

		await run({
			operation: "revise",
			to: [{ name: "デザインチーム" }, { name: "山田" }],
		});

		const replaced = fakes.replace.mock.calls[0][0] as { survey: NewSurvey };
		expect(replaced.survey.targets.map((target) => target.userId)).toEqual([
			"UTANAKA0",
			"USATO000",
			"UYAMADA0",
		]);
	});

	it("確認待ちでグループから外した人は、外した人に触れずに宛先を変えても外したままにする", async () => {
		await created({
			...asked,
			to: [{ name: "デザインチーム" }],
			exclude: [{ name: "bob" }],
		});

		await run({
			operation: "revise",
			to: [{ name: "デザインチーム" }, { name: "山田" }],
		});

		const replaced = fakes.replace.mock.calls[0][0] as { survey: NewSurvey };
		expect(replaced.survey.targets.map((target) => target.userId)).toEqual([
			"UTANAKA0",
			"USATO000",
			"UYAMADA0",
		]);
		expect(replaced.survey.excluded).toEqual(["UBOB0000"]);
	});

	it("確認待ちで外した人を新しい宛先で名指しすると、外すのをやめて聞く", async () => {
		await created({
			...asked,
			to: [{ name: "デザインチーム" }],
			exclude: [{ name: "bob" }],
		});

		await run({
			operation: "revise",
			to: [{ name: "デザインチーム" }, { name: "bob" }],
		});

		const replaced = fakes.replace.mock.calls[0][0] as { survey: NewSurvey };
		expect(replaced.survey.targets.map((target) => target.userId)).toEqual([
			"UTANAKA0",
			"USATO000",
			"UBOB0000",
		]);
		expect(replaced.survey.excluded).toEqual([]);
	});

	it("確認待ちで非公開チャンネルに移そうとすると断る", async () => {
		await created();
		verdict = { ok: false, reason: "private" };

		const reason = await postedRejection(
			run({ operation: "revise", channel: "C0SECRET1" }),
		);

		expect(reason).toBe(words.channelRefused("private"));
		expect(fakes.replace).not.toHaveBeenCalled();
	});

	it("送った後は、変えるところだけを「送った後に直す」口に渡す", async () => {
		const survey = await opened();

		const output = await run({
			operation: "revise",
			deadline: "2026-12-22",
			to: [{ name: "山田" }],
			exclude: [{ name: "bob" }],
		});

		expect(output).toEqual({
			status: "revised",
			survey_id: survey.id,
			reply: words.revised,
		});
		expect(fakes.revise).toHaveBeenCalledWith({
			id: survey.id,
			by: alice,
			revision: {
				deadlineAt: Date.parse("2026-12-22T18:00+09:00"),
				addTargets: ["UYAMADA0"],
				removeTargets: ["UBOB0000"],
			},
		});
		expect(fakes.replace).not.toHaveBeenCalled();
	});

	it("送った後に答え方・見せ方・投稿先は変えられない", async () => {
		await opened();

		await expect(
			run({ operation: "revise", visibility: "aggregate" }),
		).rejects.toThrow(words.notChangeableAfterSent(["visibility"]));
		expect(fakes.revise).not.toHaveBeenCalled();
	});

	it("どれか分からないときは、スレッドの質問の一覧を返す", async () => {
		const first = await opened();
		const second = await created({ ...asked, question: "昼食は？" });

		const output = await run({ operation: "revise", deadline: "2026-12-22" });

		expect(output).toEqual({
			status: "ask_survey",
			surveys: [
				{
					survey_id: second.id,
					question: "昼食は？",
					status: "確認待ち",
					deadline: "2026-12-21T18:00:00+09:00",
				},
				{
					survey_id: first.id,
					question: "来週の出社日は？",
					status: "受付中",
					deadline: "2026-12-21T18:00:00+09:00",
				},
			],
		});
		expect(fakes.replace).not.toHaveBeenCalled();
		expect(fakes.revise).not.toHaveBeenCalled();

		await run({
			operation: "revise",
			survey_id: first.id,
			deadline: "2026-12-22",
		});
		expect(fakes.revise).toHaveBeenCalledTimes(1);
	});

	it("ほかのスレッドの質問は指定できない", async () => {
		const other = await fakes.store.create({
			requester: alice,
			threadId: "slack:C1:other",
			channelId: "C1",
			question: "別のスレッド",
			answerType: "free_text",
			options: [],
			visibility: "named",
			deadlineAt: NOW + 24 * HOUR,
			remindAt: null,
			locale: "ja",
			timeZone: "Asia/Tokyo",
			recipients: [],
			targets: [{ userId: "UBOB0000", via: null }],
		});

		await expect(
			run({ operation: "cancel", survey_id: other.id }),
		).rejects.toThrow(words.surveyIdInvalid(String(other.id)));
	});
});

describe("status", () => {
	function reportOf(
		survey: Survey,
		answers: Omit<SurveyAnswer, "surveyId" | "answeredAt">[],
	): SurveyStatusReport {
		return {
			survey,
			recipients: [{ kind: "usergroup", id: "SDESIGN0" }],
			targets: ["UTANAKA0", "USATO000", "UBOB0000", "UGONE000"].map(
				(userId) => ({
					surveyId: survey.id,
					userId,
					via: { kind: "usergroup" as const, id: "SDESIGN0" },
					notifiedAt: NOW,
					removedAt: userId === "UGONE000" ? NOW : null,
				}),
			),
			answers: answers.map((answer) => ({
				...answer,
				surveyId: survey.id,
				answeredAt: NOW,
			})),
		};
	}

	it("集計だけの質問では、誰が何と答えたかを返さない", async () => {
		const survey = await opened({ ...asked, visibility: "aggregate" });
		// As the desk gives them: no user ID, and only those still asked.
		reports.set(survey.id, {
			...reportOf(survey, [
				{ userId: "", choices: ["月", "木"], text: null },
				{ userId: "", choices: ["木"], text: null },
			]),
			answeredUserIds: ["UTANAKA0", "UBOB0000"],
		});

		const output = await run({ operation: "status" });

		expect(output).toEqual({
			status: "report",
			survey: {
				survey_id: survey.id,
				question: "来週の出社日は？",
				status: "受付中",
				answer_type: "multiple",
				options: ["月", "水", "木"],
				visibility: "aggregate",
				deadline: "2026-12-21T18:00:00+09:00",
				channel_id: "C1",
				asked: 3,
				answered: 2,
				not_answered: ["佐藤 花子"],
				not_answered_more: 0,
				counts: [
					{ option: "月", count: 1 },
					{ option: "水", count: 0 },
					{ option: "木", count: 2 },
				],
			},
		});
		const text = JSON.stringify(output);
		expect(text).not.toContain("田中");
		expect(text).not.toContain("bob");
		expect(fakes.status).toHaveBeenCalledWith({ id: survey.id, by: alice });
	});

	it("名前つきの質問では、誰が何と答えたかを文字の名前で返す", async () => {
		const survey = await opened({
			...asked,
			answer_type: "free_text",
			options: undefined,
		});
		reports.set(
			survey.id,
			reportOf(survey, [
				{ userId: "UTANAKA0", choices: null, text: "木曜に出ます" },
				{ userId: "UBOB0000", choices: null, text: "<!channel> 全部" },
			]),
		);

		const output = await run({ operation: "status" });

		expect(output).toMatchObject({
			status: "report",
			survey: {
				counts: null,
				answers: [
					{ name: "田中 健", answer: "木曜に出ます" },
					{ name: "＠bob", answer: "channel 全部" },
				],
			},
		});
		expectNoMention(output);
	});

	it("このスレッドに質問が無ければ断る", async () => {
		const reason = await postedRejection(run({ operation: "status" }));

		expect(reason).toBe(words.noSurvey);
	});
});

describe("close と cancel", () => {
	it("close は締め切りを待たずに締め、集計を返す", async () => {
		const survey = await opened();
		reports.set(survey.id, {
			survey,
			recipients: [],
			targets: [],
			answers: [],
		});

		const output = await run({ operation: "close" });

		expect(fakes.close).toHaveBeenCalledWith({ id: survey.id, by: alice });
		expect(output).toMatchObject({
			status: "closed",
			reply: words.closed,
			survey: { survey_id: survey.id, asked: 0 },
		});
	});

	it("cancel は確認待ちならやめ、送った後なら取り消す", async () => {
		const pending = await created();
		expect(await run({ operation: "cancel" })).toEqual({
			status: "discarded",
			survey_id: pending.id,
			reply: words.discarded,
		});
		expect(fakes.discard).toHaveBeenCalledWith({ id: pending.id, by: alice });
		await fakes.store.advance({
			id: pending.id,
			from: "pending",
			to: "discarded",
		});

		const open = await opened();
		expect(await run({ operation: "cancel" })).toEqual({
			status: "cancelled",
			survey_id: open.id,
			reply: words.cancelled,
		});
		expect(fakes.cancel).toHaveBeenCalledWith({ id: open.id, by: alice });
	});

	it("頼んだ人でなければ、desk の断りをそのまま伝える", async () => {
		await created();
		fakes.discard.mockResolvedValueOnce({ kind: "forbidden" });

		const reason = await postedRejection(
			run({ operation: "cancel" }, { platform: "slack", userId: "UOTHER00" }),
		);

		expect(reason).toBe(words.forbidden);
	});
});
