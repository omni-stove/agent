import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_CANDIDATES, SlackPeople } from "./slack";

const TEAM = "T0HOME";

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});

const user = (
	id: string,
	name: string,
	realName: string,
	extra: Record<string, unknown> = {},
) => ({
	id,
	name,
	team_id: TEAM,
	real_name: realName,
	profile: {
		real_name: realName,
		display_name: "",
		title: extra.title ?? "",
	},
	...extra,
});

const USERS = [
	user("U0TANAKA1", "tanaka", "田中 太郎", { title: "デザイナー" }),
	user("U0TANAKA2", "hanako.tanaka", "田中 花子", { title: "エンジニア" }),
	user("U0SATO001", "jiro", "佐藤 次郎"),
	user("U0RETIRED", "taishoku", "退職 済男", { deleted: true }),
	user("B0BOT0001", "designbot", "Design Bot", { is_bot: true }),
	user("U0STRANGE", "gaibu", "外部 一郎", { team_id: "T0OTHER" }),
	user("U0GUEST01", "guest.user", "来客 二郎", { is_restricted: true }),
];

const GROUPS = [
	{
		id: "S0DESIGN1",
		name: "デザインチーム",
		handle: "design",
		description: "プロダクトの見た目を作る",
		date_delete: 0,
		users: ["U0TANAKA1", "U0RETIRED", "B0BOT0001", "U0GUEST01"],
	},
	{
		id: "S0SALES01",
		name: "営業",
		handle: "sales",
		description: "",
		date_delete: 0,
		users: ["U0SATO001"],
	},
	{
		id: "S0OLDDSGN",
		name: "旧デザイン",
		handle: "old-design",
		description: "",
		date_delete: 1700000000,
		users: ["U0TANAKA2"],
	},
];

const CHANNELS = [
	{ id: "C0DESIGN1", name: "design-room", purpose: { value: "相談" } },
	{ id: "C0RANDOM1", name: "random", purpose: { value: "" } },
];

type Answer = (url: URL) => Response;

const slack =
	(overrides: Record<string, Answer> = {}): Answer =>
	(url) => {
		const method = url.pathname.replace("/api/", "");
		const override = overrides[method];
		if (override !== undefined) {
			return override(url);
		}
		switch (method) {
			case "users.list":
				return json({
					ok: true,
					members: USERS,
					response_metadata: { next_cursor: "" },
				});
			case "usergroups.list":
				return json({ ok: true, usergroups: GROUPS });
			case "conversations.list":
				return json({
					ok: true,
					channels: CHANNELS,
					response_metadata: { next_cursor: "" },
				});
			case "conversations.members":
				return url.searchParams.get("cursor") === null
					? json({
							ok: true,
							members: ["U0TANAKA1", "U0STRANGE"],
							response_metadata: { next_cursor: "more" },
						})
					: json({
							ok: true,
							members: ["U0SATO001"],
							response_metadata: { next_cursor: "" },
						});
			default:
				return json({ ok: false, error: "unknown_method" });
		}
	};

function setup(
	answer: Answer = slack(),
	options: { allowGuests?: boolean; token?: string } = {},
) {
	let now = 1_000_000;
	const fetcher = vi.fn(async (input: RequestInfo | URL) =>
		answer(new URL(String(input))),
	);
	const people = new SlackPeople({
		botToken: options.token ?? "xoxb-1",
		slackTeam: async () => TEAM,
		allowGuests: async () => options.allowGuests ?? false,
		fetch: fetcher as unknown as typeof fetch,
		now: () => now,
		cache: new Map(),
	});
	const calls = (method: string) =>
		fetcher.mock.calls.filter(([url]) =>
			String(url).startsWith(`https://slack.com/api/${method}?`),
		).length;
	return {
		people,
		fetcher,
		calls,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("SlackPeople.findGroup", () => {
	it("「デザインチーム」と「design」で同じグループに決まり、メンバーを返す", async () => {
		const { people } = setup();
		const byName = await people.findGroup({ name: "デザインチーム" });
		const byHandle = await people.findGroup({ name: "design" });
		expect(byName).toEqual(byHandle);
		expect(byName).toEqual({
			status: "found",
			found: {
				groupId: "S0DESIGN1",
				name: "デザインチーム",
				handle: "design",
				description: "プロダクトの見た目を作る",
				members: ["U0TANAKA1"],
				excludedMembers: true,
				membersIncomplete: false,
			},
		});
	});

	it("メンションやハンドルの書き方の違いでも同じグループに決まる", async () => {
		const { people } = setup();
		for (const name of [
			"<!subteam^S0DESIGN1|@design>",
			"S0DESIGN1",
			"@Design",
			"ｄｅｓｉｇｎ チーム",
		]) {
			const lookup = await people.findGroup({ name });
			expect(lookup.status === "found" && lookup.found.groupId).toBe(
				"S0DESIGN1",
			);
		}
	});

	it("無効なグループは返さない", async () => {
		const { people } = setup();
		const lookup = await people.findGroup({ name: "old-design" });
		expect(JSON.stringify(lookup)).not.toContain("S0OLDDSGN");
	});

	it("ゲストを許すと、グループのメンバーにゲストも入る", async () => {
		const { people } = setup(slack(), { allowGuests: true });
		const lookup = await people.findGroup({ name: "design" });
		expect(lookup.status === "found" && lookup.found.members).toEqual([
			"U0TANAKA1",
			"U0GUEST01",
		]);
	});

	it("usergroups:read が無いと、グループだけが理由つきで読めず、人は見つかる", async () => {
		const { people } = setup(
			slack({
				"usergroups.list": () =>
					json({
						ok: false,
						error: "missing_scope",
						needed: "usergroups:read",
					}),
			}),
		);
		expect(await people.findGroup({ name: "design" })).toEqual({
			status: "unreadable",
			reason: { kind: "missing_scope", scope: "usergroups:read" },
		});
		const person = await people.findPerson({ name: "tanaka" });
		expect(person.status === "found" && person.found.userId).toBe("U0TANAKA1");
		const channel = await people.findChannel({ name: "random" });
		expect(channel.status).toBe("found");
	});
});

describe("SlackPeople.findPerson", () => {
	it("「田中さん」が別表記の tanaka で見つかる", async () => {
		const { people } = setup();
		const lookup = await people.findPerson({
			name: "田中さん",
			aliases: ["tanaka"],
		});
		expect(lookup).toEqual({
			status: "found",
			found: {
				userId: "U0TANAKA1",
				displayName: null,
				realName: "田中 太郎",
				username: "tanaka",
				title: "デザイナー",
				guest: false,
			},
		});
	});

	it("同姓が 2 人いると、肩書きつきの候補を返す", async () => {
		const { people } = setup();
		const lookup = await people.findPerson({ name: "田中さん" });
		expect(lookup.status).toBe("candidates");
		if (lookup.status !== "candidates") {
			return;
		}
		expect(
			lookup.candidates.map(({ userId, realName, username, title }) => ({
				userId,
				realName,
				username,
				title,
			})),
		).toEqual([
			{
				userId: "U0TANAKA1",
				realName: "田中 太郎",
				username: "tanaka",
				title: "デザイナー",
			},
			{
				userId: "U0TANAKA2",
				realName: "田中 花子",
				username: "hanako.tanaka",
				title: "エンジニア",
			},
		]);
		expect(lookup.more).toBe(false);
	});

	it("部分一致が 1 件だけでも、決まったことにはせず候補として返す", async () => {
		const { people } = setup();
		const lookup = await people.findPerson({ name: "佐藤" });
		expect(lookup).toMatchObject({
			status: "candidates",
			candidates: [{ userId: "U0SATO001" }],
		});
	});

	it("メンションと ID でも見つかる", async () => {
		const { people } = setup();
		for (const name of ["<@U0TANAKA2>", "<@U0TANAKA2|hanako>", "U0TANAKA2"]) {
			const lookup = await people.findPerson({ name });
			expect(lookup.status === "found" && lookup.found.userId).toBe(
				"U0TANAKA2",
			);
		}
	});

	it.each([
		["退職者", "taishoku", "U0RETIRED"],
		["bot", "designbot", "B0BOT0001"],
		["社外の人", "gaibu", "U0STRANGE"],
		["ゲスト", "guest.user", "U0GUEST01"],
		["Slackbot", "slackbot", "USLACKBOT"],
	])("%sは、名前でも ID でも出ない", async (_, name, userId) => {
		const { people } = setup(
			slack({
				"users.list": () =>
					json({
						ok: true,
						members: [...USERS, user("USLACKBOT", "slackbot", "Slackbot")],
					}),
			}),
		);
		for (const query of [{ name }, { name: `<@${userId}>` }]) {
			const lookup = await people.findPerson(query);
			expect(lookup.status).not.toBe("found");
			expect(JSON.stringify(lookup)).not.toContain(userId);
		}
	});

	it("ゲストを許すと、ゲストも見つかる", async () => {
		const { people } = setup(slack(), { allowGuests: true });
		const lookup = await people.findPerson({ name: "guest.user" });
		expect(lookup).toMatchObject({
			status: "found",
			found: { userId: "U0GUEST01", guest: true },
		});
	});

	it("見つからなければ、綴りの近い人を返す", async () => {
		const { people } = setup();
		expect(await people.findPerson({ name: "tanka" })).toMatchObject({
			status: "not_found",
			near: [{ userId: "U0TANAKA1" }],
			truncated: false,
		});
	});

	it("候補は上限までしか返さず、残りがあることを返す", async () => {
		const many = Array.from({ length: MAX_CANDIDATES + 2 }, (_, index) =>
			user(`U0SUZUKI${index}`, `suzuki${index}`, `鈴木 ${index}郎`),
		);
		const { people } = setup(
			slack({ "users.list": () => json({ ok: true, members: many }) }),
		);
		const lookup = await people.findPerson({ name: "鈴木" });
		expect(lookup).toMatchObject({ status: "candidates", more: true });
		expect(lookup.status === "candidates" && lookup.candidates).toHaveLength(
			MAX_CANDIDATES,
		);
	});

	it("ページを辿って読み、上限で打ち切ったときは見つからないと言い切らない", async () => {
		const { people, calls } = setup(
			slack({
				"users.list": (url) =>
					json({
						ok: true,
						members: [
							user(
								`U0PAGE${url.searchParams.get("cursor") ?? "0"}`,
								"someone",
								"誰か",
							),
						],
						response_metadata: { next_cursor: "next" },
					}),
			}),
		);
		expect(await people.findPerson({ name: "nobody" })).toEqual({
			status: "not_found",
			near: [],
			truncated: true,
		});
		expect(calls("users.list")).toBeGreaterThan(1);
	});

	it("回数制限に当たると、その旨と待つ秒数を返し、次は読み直す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		let limited = true;
		const { people, calls } = setup(
			slack({
				"users.list": () =>
					limited
						? json({ ok: false }, 429, { "Retry-After": "30" })
						: json({ ok: true, members: USERS }),
			}),
		);
		expect(await people.findPerson({ name: "tanaka" })).toEqual({
			status: "unreadable",
			reason: { kind: "rate_limited", retryAfterSeconds: 30 },
		});
		limited = false;
		expect((await people.findPerson({ name: "tanaka" })).status).toBe("found");
		expect(calls("users.list")).toBe(2);
	});

	it("一覧は 10 分ほど覚えておき、過ぎたら読み直す", async () => {
		const { people, calls, advance } = setup();
		await people.findPerson({ name: "tanaka" });
		advance(9 * 60 * 1000);
		await people.findPerson({ name: "jiro" });
		expect(calls("users.list")).toBe(1);
		advance(2 * 60 * 1000);
		await people.findPerson({ name: "jiro" });
		expect(calls("users.list")).toBe(2);
	});

	it("トークンが無ければ、Slack を呼ばずに読めないと返す", async () => {
		const { people, fetcher } = setup(slack(), { token: "" });
		expect(await people.findPerson({ name: "tanaka" })).toEqual({
			status: "unreadable",
			reason: { kind: "not_configured" },
		});
		expect(fetcher).not.toHaveBeenCalled();
	});
});

describe("SlackPeople.findChannel", () => {
	it("公開チャンネルのメンバーをページを辿って読み、社外の人を除いたことを返す", async () => {
		const { people, fetcher } = setup();
		expect(await people.findChannel({ name: "#design-room" })).toEqual({
			status: "found",
			found: {
				channelId: "C0DESIGN1",
				name: "design-room",
				purpose: "相談",
				members: ["U0TANAKA1", "U0SATO001"],
				excludedMembers: true,
				membersIncomplete: false,
			},
		});
		const listUrl = new URL(
			String(
				fetcher.mock.calls.find(([url]) =>
					String(url).includes("conversations.list"),
				)?.[0],
			),
		);
		expect(listUrl.searchParams.get("types")).toBe("public_channel");
	});

	it("一覧に無いチャンネル（非公開など）は ID で指しても見つからない", async () => {
		const { people, calls } = setup();
		const lookup = await people.findChannel({ name: "<#C0PRIVATE|secret>" });
		expect(lookup).toEqual({ status: "not_found", near: [], truncated: false });
		expect(calls("conversations.members")).toBe(0);
	});
});
