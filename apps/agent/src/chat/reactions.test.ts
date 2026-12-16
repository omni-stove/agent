import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ConversationReply,
	ConversationTurn,
} from "../conversation/conversation";
import {
	ChatIngress,
	type ChatThread,
	DONE_REACTION,
	FAILED_REACTION,
	MENTION_REACTION,
	type ThreadHandle,
} from "./ingress";
import { chatWords } from "./messages";
import {
	type ChatReaction,
	memoryReactionClaims,
	REACTION_CLAIM_TTL_MS,
	type ReactedPost,
	slackReactedPosts,
} from "./reactions";

afterEach(() => {
	vi.restoreAllMocks();
});

const CHANNEL = "C0DEV";
const POST_TS = "1700000000.000200";
const PARENT_TS = "1700000000.000100";

describe("slackReactedPosts", () => {
	let tokens = 0;

	/**
	 * A reader over a fake Slack whose channel is `channel` and whose `conversations.replies` answers `replies`.
	 * Each reader has its own token, so that `auth.test`'s cache does not carry over between tests.
	 */
	function reader(
		channel: Record<string, unknown> | { error: string },
		replies: Record<string, unknown>,
	) {
		const calls: string[] = [];
		const fetcher = vi.fn<typeof fetch>(async (input) => {
			const url = new URL(String(input));
			calls.push(url.pathname.replace("/api/", ""));
			if (url.pathname === "/api/auth.test") {
				return Response.json({
					ok: true,
					team_id: "T0",
					user_id: "U0AGENT",
					bot_id: "B0AGENT",
				});
			}
			if (url.pathname === "/api/conversations.info") {
				return Response.json(
					"error" in channel
						? { ok: false, ...channel }
						: { ok: true, channel },
				);
			}
			if (url.pathname === "/api/conversations.replies") {
				return Response.json(replies);
			}
			return new Response(null, { status: 404 });
		});
		tokens += 1;
		return {
			read: slackReactedPosts({ SLACK_BOT_TOKEN: `xoxb-${tokens}` }, fetcher)
				.read,
			calls,
		};
	}

	const publicChannel = { id: CHANNEL, is_channel: true, is_private: false };

	it("公開チャンネルのスレッドの返信を読み、本文・添付・スレッドを返す", async () => {
		const r = reader(publicChannel, {
			ok: true,
			messages: [
				{ ts: PARENT_TS, user: "U0BOB", text: "親" },
				{
					ts: POST_TS,
					thread_ts: PARENT_TS,
					user: "U0BOB",
					text: "この画面を直したい",
					files: [
						{
							id: "F1",
							name: "shot.png",
							mimetype: "image/png",
							size: 10,
							url_private: "https://files.slack.com/shot.png",
						},
					],
					reactions: [
						{ name: "robot_face", users: ["U0ALICE"], count: 1 },
						{ name: "eyes", users: ["U0ALICE"], count: 1 },
					],
				},
			],
		});
		expect(await r.read(CHANNEL, POST_TS)).toEqual({
			threadId: `slack:${CHANNEL}:${PARENT_TS}`,
			messageId: POST_TS,
			text: "この画面を直したい",
			files: [
				{
					name: "shot.png",
					mimeType: "image/png",
					size: 10,
					url: "https://files.slack.com/shot.png",
					messageId: POST_TS,
				},
			],
			byAgent: false,
			taken: false,
			failed: false,
		} satisfies ReactedPost);
	});

	it("スレッドの無い投稿はその投稿のスレッドで答える", async () => {
		const r = reader(publicChannel, {
			ok: true,
			messages: [{ ts: POST_TS, user: "U0BOB", text: "直して" }],
		});
		expect((await r.read(CHANNEL, POST_TS))?.threadId).toBe(
			`slack:${CHANNEL}:${POST_TS}`,
		);
	});

	it("agent の投稿か、agent の 👀・✅・❌ が付いているかを見分ける", async () => {
		const own = reader(publicChannel, {
			ok: true,
			messages: [{ ts: POST_TS, bot_id: "B0AGENT", text: "答えです" }],
		});
		expect((await own.read(CHANNEL, POST_TS))?.byAgent).toBe(true);

		const taken = reader(publicChannel, {
			ok: true,
			messages: [
				{
					ts: POST_TS,
					user: "U0BOB",
					text: "直して",
					reactions: [{ name: "white_check_mark", users: ["U0AGENT"] }],
				},
			],
		});
		expect(await taken.read(CHANNEL, POST_TS)).toMatchObject({
			taken: true,
			failed: false,
		});

		const failed = reader(publicChannel, {
			ok: true,
			messages: [
				{
					ts: POST_TS,
					user: "U0BOB",
					text: "直して",
					reactions: [{ name: "x", users: ["U0AGENT"] }],
				},
			],
		});
		expect(await failed.read(CHANNEL, POST_TS)).toMatchObject({
			taken: false,
			failed: true,
		});
	});

	it.each([
		["非公開チャンネル", { id: CHANNEL, is_channel: true, is_private: true }],
		["DM", { id: "D0DM", is_im: true }],
		["グループ DM", { id: "G0MP", is_mpim: true, is_private: true }],
	])("%s の投稿は読まずに null を返す", async (_, channel) => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const r = reader(channel, { ok: true, messages: [] });
		expect(await r.read(CHANNEL, POST_TS)).toBe(null);
		expect(r.calls).toEqual(["conversations.info"]);
	});

	it("読めない投稿は null、Slack の障害は投げる", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		expect(
			await reader(publicChannel, {
				ok: false,
				error: "not_in_channel",
			}).read(CHANNEL, POST_TS),
		).toBe(null);
		expect(
			await reader(publicChannel, { ok: true, messages: [] }).read(
				CHANNEL,
				POST_TS,
			),
		).toBe(null);
		await expect(
			reader(publicChannel, { ok: false, error: "ratelimited" }).read(
				CHANNEL,
				POST_TS,
			),
		).rejects.toThrow("ratelimited");
	});
});

describe("memoryReactionClaims", () => {
	it("同じ投稿は一度だけ取れ、手放すか期限が切れたら取り直せる", async () => {
		let now = 0;
		const claims = memoryReactionClaims(() => now);
		expect(await claims.claim("a")).toBe(true);
		expect(await claims.claim("a")).toBe(false);
		expect(await claims.claim("b")).toBe(true);
		await claims.release("a");
		expect(await claims.claim("a")).toBe(true);
		now = REACTION_CLAIM_TTL_MS;
		expect(await claims.claim("b")).toBe(true);
	});
});

describe("ChatIngress.reaction", () => {
	const reactedThreadId = `slack:${CHANNEL}:${PARENT_TS}`;

	const reply = (text: string): ConversationReply => ({
		text,
		ephemeral: null,
		posts: [],
		toolCalls: [],
		usage: [],
	});

	const summon = (overrides: Partial<ChatReaction> = {}): ChatReaction => ({
		rawEmoji: "robot_face",
		added: true,
		user: { userId: "U0ALICE", isMe: false },
		threadId: `slack:${CHANNEL}:${POST_TS}`,
		messageId: POST_TS,
		...overrides,
	});

	/**
	 * An ingress whose Slack has the post `post` (or none), answering turns with `converse`. The reactions put on and
	 * taken off, what is posted and the threads subscribed are kept in order.
	 */
	function setup(
		options: {
			post?: Partial<ReactedPost> | null;
			converse?: (turn: ConversationTurn) => Promise<ConversationReply>;
			membership?: (userId: string) => boolean;
		} = {},
	) {
		const turns: ConversationTurn[] = [];
		const reactions: string[] = [];
		const posted: { to: string; markdown: string }[] = [];
		const subscribed: string[] = [];
		const reads: string[] = [];
		const converse =
			options.converse ?? (async () => reply("この画面を直します"));
		const handle = {
			locale: () => "ja",
			async converse(turn: ConversationTurn) {
				turns.push(turn);
				return { ...(await converse(turn)), card: null };
			},
		} as unknown as ThreadHandle;
		const thread = (threadId: string): ChatThread => ({
			id: threadId,
			post: async (message) => {
				posted.push({ to: threadId, markdown: message.markdown });
			},
			postEphemeral: async () => null,
			subscribe: async () => {
				subscribed.push(threadId);
			},
			unsubscribe: async () => undefined,
			adapter: {
				addReaction: async (_to, messageId, emoji) => {
					reactions.push(`+${emoji}@${messageId}`);
				},
				removeReaction: async (_to, messageId, emoji) => {
					reactions.push(`-${emoji}@${messageId}`);
				},
			},
		});
		const ingress = new ChatIngress({
			threads: async () => handle,
			poster: () => ({
				postMessage: async () => ({ id: "1" }),
				editMessage: async () => undefined,
				openDM: async (userId) => `slack:D${userId}:`,
			}),
			origin: () => "https://agent.example.com",
			membership: async (user) => options.membership?.(user.userId) ?? true,
			reactedPosts: {
				async read(channelId, messageId) {
					reads.push(`${channelId}:${messageId}`);
					if (options.post === null) {
						return null;
					}
					return {
						threadId: reactedThreadId,
						messageId,
						text: "この画面を直したい",
						files: [],
						byAgent: false,
						taken: false,
						failed: false,
						...options.post,
					};
				},
			},
			openThread: thread,
		});
		return { ingress, turns, reactions, posted, subscribed, reads };
	}

	it("🤖 を付けた人の頼みとして投稿のスレッドで答え、購読し、👀 を ✅ に変える", async () => {
		const t = setup();
		await t.ingress.reaction(summon());
		expect(t.turns).toEqual([
			{
				threadId: reactedThreadId,
				threadUrl: `https://slack.com/archives/${CHANNEL}/p1700000000000100`,
				channel: { platform: "slack", channelId: CHANNEL },
				user: { platform: "slack", userId: "U0ALICE" },
				posts: ["この画面を直したい"],
				origin: "https://agent.example.com",
			},
		]);
		expect(t.posted).toEqual([
			{ to: reactedThreadId, markdown: "この画面を直します" },
		]);
		expect(t.subscribed).toEqual([reactedThreadId]);
		expect(t.reactions).toEqual([
			`+${MENTION_REACTION}@${POST_TS}`,
			`-${MENTION_REACTION}@${POST_TS}`,
			`+${DONE_REACTION}@${POST_TS}`,
		]);
	});

	it("投稿の添付をターンに渡す", async () => {
		const files = [
			{
				name: "shot.png",
				mimeType: "image/png",
				size: 10,
				url: "https://files.slack.com/shot.png",
				messageId: POST_TS,
			},
		];
		const t = setup({ post: { files } });
		await t.ingress.reaction(summon());
		expect(t.turns[0]?.files).toEqual(files);
	});

	it.each([
		["ほかの絵文字", summon({ rawEmoji: "thumbsup" })],
		["外したリアクション", summon({ added: false })],
		[
			"agent 自身のリアクション",
			summon({ user: { userId: "U0AGENT", isMe: true } }),
		],
		[
			"Discord のリアクション",
			summon({ threadId: "discord:1200000000000000000:1300000000000000000" }),
		],
	])("%s には何もしない", async (_, event) => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const t = setup();
		await t.ingress.reaction(event);
		expect(t.reads).toEqual([]);
		expect(t.turns).toEqual([]);
		expect(t.reactions).toEqual([]);
	});

	it("agent を使えない人のリアクションには何も返さない", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const t = setup({ membership: (userId) => userId !== "U0GUEST" });
		await t.ingress.reaction(summon({ user: { userId: "U0GUEST" } }));
		expect(t.reads).toEqual([]);
		expect(t.posted).toEqual([]);
		expect(t.reactions).toEqual([]);
	});

	it.each([
		["agent 自身の投稿", { byAgent: true }],
		["agent の 👀 か ✅ が付いている投稿", { taken: true }],
		["本文も添付も無い投稿", { text: "  " }],
	])("%s には答えない", async (_, post) => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const t = setup({ post });
		await t.ingress.reaction(summon());
		expect(t.turns).toEqual([]);
		expect(t.posted).toEqual([]);
		expect(t.reactions).toEqual([]);
		expect(t.subscribed).toEqual([]);
	});

	it("非公開チャンネルや DM など、読めない投稿には答えない", async () => {
		const t = setup({ post: null });
		await t.ingress.reaction(summon());
		expect(t.reads).toEqual([`${CHANNEL}:${POST_TS}`]);
		expect(t.turns).toEqual([]);
	});

	it("同じイベントが2回届いても、もう1人が付けても、答えは1回", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		let release: () => void = () => undefined;
		const answering = new Promise<void>((resolve) => {
			release = resolve;
		});
		const t = setup({
			converse: async () => {
				await answering;
				return reply("この画面を直します");
			},
		});
		const first = t.ingress.reaction(summon());
		const duplicate = t.ingress.reaction(summon());
		const second = t.ingress.reaction(
			summon({ user: { userId: "U0CAROL", isMe: false } }),
		);
		await Promise.all([duplicate, second]);
		release();
		await first;
		expect(t.turns).toHaveLength(1);
		expect(t.posted).toHaveLength(1);
	});

	it("答えられなければ ❌ を付け、付け直すとやり直せる", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let fail = true;
		const t = setup({
			converse: async () => {
				if (fail) {
					throw new Error("model is down");
				}
				return reply("この画面を直します");
			},
		});
		await t.ingress.reaction(summon());
		expect(t.posted).toEqual([
			{ to: reactedThreadId, markdown: chatWords("ja").turnFailed },
		]);
		expect(t.reactions).toEqual([
			`+${MENTION_REACTION}@${POST_TS}`,
			`-${MENTION_REACTION}@${POST_TS}`,
			`+${FAILED_REACTION}@${POST_TS}`,
		]);

		fail = false;
		const retried = setup({ post: { failed: true } });
		await retried.ingress.reaction(summon());
		expect(retried.reactions).toEqual([
			`-${FAILED_REACTION}@${POST_TS}`,
			`+${MENTION_REACTION}@${POST_TS}`,
			`-${MENTION_REACTION}@${POST_TS}`,
			`+${DONE_REACTION}@${POST_TS}`,
		]);
		await t.ingress.reaction(summon());
		expect(t.turns).toHaveLength(2);
	});
});
