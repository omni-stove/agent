import { createHmac } from "node:crypto";
import { Card, type CardElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarChangeCard } from "../calendar-changes/card";
import type { CalendarChange } from "../calendar-changes/store";
import type {
	ConversationReply,
	ConversationTurn,
} from "../conversation/conversation";
import type { ImageRequestRecord } from "../images/store";
import type { MeetingProposal } from "../meetings/store";
import type { QuestionActionEvent } from "../questions/actions";
import type { RelayReplyDeps } from "../relays/relays";
import type { RelayRecord } from "../relays/store";
import { answerModal, SURVEY_TEXT_FIELD } from "../surveys/modal";
import type { Survey } from "../surveys/types";
import type {
	Env,
	IssueThreadLink,
	Platform,
	RequestRecord,
	ThreadGitHubEvent,
	ThreadPost,
} from "../types";
import {
	ChatIngress,
	type ChatMessage,
	type ChatThread,
	DONE_REACTION,
	FAILED_REACTION,
	MENTION_REACTION,
	type MembershipCheck,
	parseThreadId,
	type SurveyIngressDeps,
	stripLeadingMention,
	type ThreadHandle,
} from "./ingress";
import { chatWords } from "./messages";
import { verifySlackSignature } from "./slack-signature";

const {
	turnFailed: TURN_FAILED_REPLY,
	privateDeliveryFailed: PRIVATE_DELIVERY_FAILED_REPLY,
	screenshotsUnavailable: SCREENSHOTS_UNAVAILABLE_NOTICE,
} = chatWords("ja");

afterEach(() => {
	vi.restoreAllMocks();
});

describe("verifySlackSignature", () => {
	const secret = "signing-secret";
	const now = () => 1_700_000_000_000;
	const body = new TextEncoder().encode('{"type":"url_verification"}');
	const sign = (timestamp: string, key = secret) =>
		`v0=${createHmac("sha256", key)
			.update(`v0:${timestamp}:`)
			.update(body)
			.digest("hex")}`;

	it("正しい署名と5分以内の時刻なら通す", async () => {
		const timestamp = "1700000000";
		expect(
			await verifySlackSignature({
				secret,
				timestamp,
				signature: sign(timestamp),
				body,
				now,
			}),
		).toBe(true);
	});

	it.each([
		["鍵が違う", "1700000000", (ts: string) => sign(ts, "other")],
		["5分より古い", "1699999699", (ts: string) => sign(ts)],
		["5分より先", "1700000301", (ts: string) => sign(ts)],
		["v0= が無い", "1700000000", (ts: string) => sign(ts).slice(3)],
		["時刻が数でない", "soon", (ts: string) => sign(ts)],
	])("%s なら通さない", async (_, timestamp, signature) => {
		expect(
			await verifySlackSignature({
				secret,
				timestamp,
				signature: signature(timestamp),
				body,
				now,
			}),
		).toBe(false);
	});

	it("ヘッダが無い・secret が空なら通さない", async () => {
		const timestamp = "1700000000";
		expect(
			await verifySlackSignature({
				secret,
				timestamp: undefined,
				signature: undefined,
				body,
				now,
			}),
		).toBe(false);
		expect(
			await verifySlackSignature({
				secret: "",
				timestamp,
				signature: sign(timestamp, ""),
				body,
				now,
			}),
		).toBe(false);
	});
});

describe("parseThreadId", () => {
	it("Slack のスレッド ID からチャンネルとスレッドへのリンクを作る", () => {
		expect(parseThreadId("slack:C0DEV:1700000000.000100")).toEqual({
			channel: { platform: "slack", channelId: "C0DEV" },
			url: "https://slack.com/archives/C0DEV/p1700000000000100",
		});
	});

	const unreadable = [
		"teams:19:abc@thread.tacv2:1",
		"discord:1200000000000000000",
		"unknown:C0DEV:1",
		"C0DEV:1700000000.000100",
		"slack:C0DEV",
		"slack:C0DEV:",
		"slack::1700000000.000100",
	];
	it.each(unreadable)("%s は読めない", (threadId) => {
		expect(parseThreadId(threadId)).toBe(null);
	});
});

describe("stripLeadingMention", () => {
	it("先頭のメンションだけを外し、後のメンションは残す", () => {
		expect(
			stripLeadingMention("slack", "<@U0AGENT> <@U0TARO> を登録して"),
		).toBe("<@U0TARO> を登録して");
		expect(stripLeadingMention("slack", "@agent 直して")).toBe("直して");
		expect(stripLeadingMention("slack", "直して")).toBe("直して");
	});

	it("Teams と Discord のメンションもそれぞれの書き方で外す", () => {
		expect(stripLeadingMention("teams", "<at>agent</at> 直して")).toBe(
			"直して",
		);
		expect(
			stripLeadingMention("discord", "<@1100000000000000000> 直して"),
		).toBe("直して");
	});

	it("表に無いプラットフォームの投稿はそのまま返す", () => {
		expect(
			stripLeadingMention("unknown" as Platform, "<@U0AGENT> 直して"),
		).toBe("<@U0AGENT> 直して");
	});
});

/** A thread that answers nothing and posts nothing; tests override what they exercise. */
const idleThread: ThreadHandle = {
	locale: () => "ja",
	converse: async () => ({
		text: null,
		ephemeral: null,
		posts: [],
		toolCalls: [],
		card: null,
	}),
	rememberCard: () => undefined,
	rememberDecisionCard: () => undefined,
	rememberHandoverCard: () => undefined,
	rememberBookingCard: () => undefined,
	rememberMeetingCard: () => undefined,
	rememberCalendarChangeCard: () => undefined,
	rememberImageCard: () => undefined,
	rememberImages: () => undefined,
	imageRequest: () => null,
	completeImageRequest: () => ({ kind: "rejected", reason: "not used" }),
	writeImageDraft: async () => null,
	retryImageRequest: () => ({ kind: "rejected", reason: "" }),
	closeImageRedraws: () => [],
	drawImageRequest: async () => ({ request: null, posts: [] }),
	pressQuestionButton: async () => ({ kind: "unregistered" }),
	pressDecisionButton: async () => ({ kind: "unregistered" }),
	pressHandoverButton: async () => ({ kind: "unregistered" }),
	pressBookingButton: async () => ({ kind: "rejected", reason: "not used" }),
	pressMeetingButton: async () => ({ kind: "rejected", reason: "not used" }),
	pressCalendarChangeButton: async () => ({
		kind: "rejected",
		reason: "not used",
	}),
	pressMeetingPrepButton: () => ({ kind: "rejected", reason: "not used" }),
	receivePlannerResult: async () => [],
	receiveResult: async () => [],
	receiveGitHubEvent: async () => [],
};

describe("ChatIngress", () => {
	const threadId = "slack:C0DEV:1700000000.000100";
	const request: RequestRecord = {
		id: 1,
		repo: "acme/app",
		issueNumber: 12,
		status: "waiting",
		delegateAll: false,
		requestedBy: { platform: "slack", userId: "U1" },
		createdAt: 0,
		updatedAt: 0,
	};

	/**
	 * An ingress over one thread answering with `converse`. What is posted to the thread, shown ephemerally and
	 * sent by DM is kept in order in `sent`; `options` set the origin given to turns (defaults to
	 * `https://agent.example.com`) and how the ephemeral, the DM and reactions fare. Reactions put on posts are
	 * kept in `reactions`, and those taken off in `removed`.
	 */
	function setup(
		converse: (turn: ConversationTurn) => Promise<ConversationReply>,
		options: {
			origin?: string | null;
			ephemeral?: "shown" | "unsupported" | "fails";
			dm?: "works" | "fails";
			reaction?: "works" | "fails";
			membership?: MembershipCheck;
			/** The thread's language, as its Agent tells it. */
			locale?: ThreadHandle["locale"];
			unsubscribe?: "works" | "fails";
			relays?: RelayReplyDeps["store"];
			/** What the thread's Agent does apart from the turn. */
			handle?: Partial<ThreadHandle>;
		} = {},
	) {
		const turns: ConversationTurn[] = [];
		const edited: { messageId: string; card: unknown }[] = [];
		const reactions: { to: string; messageId: string; emoji: string }[] = [];
		const removed: { to: string; messageId: string; emoji: string }[] = [];
		const posted: string[] = [];
		const sent: { to: string; markdown: string }[] = [];
		const handle: ThreadHandle = {
			...idleThread,
			...options.handle,
			locale: options.locale ?? idleThread.locale,
			async converse(turn) {
				turns.push(turn);
				return { ...(await converse(turn)), card: null };
			},
		};
		const ingress = new ChatIngress({
			threads: async () => handle,
			poster: () => ({
				postMessage: async (to, message) => {
					if ("markdown" in message) {
						sent.push({ to, markdown: message.markdown });
					}
					return { id: "1700000100.000001" };
				},
				editMessage: async (_to, messageId, card) => {
					edited.push({ messageId, card });
				},
				openDM: async (userId) => {
					if (options.dm === "fails") {
						throw new Error("cannot_dm");
					}
					return `slack:D${userId}:`;
				},
			}),
			origin: () =>
				options.origin === undefined
					? "https://agent.example.com"
					: options.origin,
			...(options.membership === undefined
				? {}
				: { membership: options.membership }),
			...(options.relays === undefined ? {} : { relays: options.relays }),
		});
		let subscribed = false;
		const thread: ChatThread = {
			id: threadId,
			post: async (message) => {
				posted.push(message.markdown);
				sent.push({ to: threadId, markdown: message.markdown });
			},
			postEphemeral: async (user, message) => {
				if (options.ephemeral === "fails") {
					throw new Error("user_not_in_channel");
				}
				if (options.ephemeral === "unsupported") {
					return null;
				}
				sent.push({ to: `ephemeral:${user}`, markdown: message.markdown });
				return { id: "", threadId, usedFallback: false };
			},
			subscribe: async () => {
				subscribed = true;
			},
			unsubscribe: async () => {
				if (options.unsubscribe === "fails") {
					throw new Error("state_unavailable");
				}
				subscribed = false;
			},
			adapter: {
				addReaction: async (to, messageId, emoji) => {
					if (options.reaction === "fails") {
						throw new Error("missing_scope");
					}
					reactions.push({ to, messageId, emoji });
				},
				removeReaction: async (to, messageId, emoji) => {
					if (options.reaction === "fails") {
						throw new Error("missing_scope");
					}
					removed.push({ to, messageId, emoji });
				},
			},
		};
		return {
			ingress,
			thread,
			turns,
			posted,
			sent,
			edited,
			reactions,
			removed,
			subscribed: () => subscribed,
		};
	}

	const reply = (
		text: string | null,
		ephemeral: string | null = null,
	): ConversationReply => ({
		text,
		ephemeral,
		posts: [],
		toolCalls: [],
		usage: [],
	});

	let postSequence = 0;
	const post = (
		userId: string,
		text: string,
		isMe = false,
		isMention = false,
	): ChatMessage => ({
		id: `1700000000.${String(++postSequence).padStart(6, "0")}`,
		text,
		isMention,
		author: { userId, isMe },
	});

	it("スレッドに投稿が来たら、ターンの前に描いた画像の「同じプロンプトで描き直す」を取り下げる", async () => {
		const order: string[] = [];
		const drawn = {
			id: 3,
			use: "character",
			description: "銀髪の騎士",
			aspect: null,
			template: null,
			templateDescription: null,
			prompt: "a silver-haired knight",
			draft: null,
			references: [],
			offeredImages: [],
			status: "drawn",
			requestedBy: { platform: "slack", userId: "U0BOB" },
			cardMessageId: "REDRAW",
			createdAt: 0,
			updatedAt: 0,
		} satisfies ImageRequestRecord;
		const t = setup(
			async () => {
				order.push("turn");
				return reply("はい");
			},
			{
				handle: {
					closeImageRedraws: () => {
						order.push("close");
						return [drawn];
					},
				},
			},
		);

		await t.ingress.message(t.thread, post("U0BOB", "次は背景を描いて"));

		expect(order).toEqual(["close", "turn"]);
		expect(t.edited).toEqual([
			{
				messageId: "REDRAW",
				card: expect.objectContaining({ title: "キャラクターを描きました" }),
			},
		]);
		expect(JSON.stringify(t.edited[0]?.card)).not.toContain("描き直す");
	});

	describe("channel_post で届けた投稿への返信", () => {
		const SOURCE = "slack:C0SRC:1699999000.000100";

		/** D1's `relays` holding one delivered post, whose replies are in `threadId`. */
		function relayStore() {
			const claims: string[] = [];
			let claimed: string | null = null;
			const store: RelayReplyDeps["store"] = {
				async claimReply(thread, messageId) {
					if (thread !== threadId || claimed !== null) {
						return null;
					}
					claimed = messageId;
					claims.push(messageId);
					return {
						id: 1,
						channel: { platform: "slack", channelId: "C0DEV" },
						threadId,
						sourceThreadId: SOURCE,
						requestedBy: { platform: "slack", userId: "U0ALICE" },
						locale: "ja",
						createdAt: 0,
						repliedAt: 1,
						replyMessageId: messageId,
					} satisfies RelayRecord;
				},
				async releaseReply(_thread, messageId) {
					if (claimed === messageId) {
						claimed = null;
						claims.splice(claims.indexOf(messageId), 1);
					}
				},
			};
			return { store, claims };
		}

		it("購読していないスレッドの最初の返信だけを元スレッドに知らせ、ターンにはしない", async () => {
			const relays = relayStore();
			const t = setup(async () => reply("…"), { relays: relays.store });

			await t.ingress.otherMessage(
				t.thread,
				post("U0AGENT", "届けました", true),
			);
			const first = post("U0BOB", "確認します");
			await t.ingress.otherMessage(t.thread, first);
			await t.ingress.otherMessage(t.thread, post("U0CAROL", "私も見ます"));

			expect(relays.claims).toEqual([first.id]);
			expect(t.sent).toEqual([
				{
					to: SOURCE,
					markdown: expect.stringMatching(
						/^<@U0ALICE> <#C0DEV> に届けた投稿に\[返信\]\(https:\/\/slack\.com\/archives\/C0DEV\//,
					),
				},
			]);
			expect(t.turns).toEqual([]);
			expect(t.reactions).toEqual([]);
		});

		it("使えない人の返信は知らせない", async () => {
			const relays = relayStore();
			const t = setup(async () => reply("…"), {
				relays: relays.store,
				membership: async (user) => user.userId !== "U0GUEST",
			});

			await t.ingress.otherMessage(t.thread, post("U0GUEST", "ゲストです"));

			expect(relays.claims).toEqual([]);
			expect(t.sent).toEqual([]);
		});

		it("購読中のスレッドやメンションの返信も元スレッドに知らせてから答える", async () => {
			const relays = relayStore();
			const t = setup(async () => reply("了解です"), { relays: relays.store });

			await t.ingress.mention(
				t.thread,
				post("U0BOB", "<@U0AGENT> これは何の件？", false, true),
			);

			expect(relays.claims).toHaveLength(1);
			expect(t.sent.map((each) => each.to)).toEqual([SOURCE, threadId]);
			expect(t.turns).toHaveLength(1);
		});

		it("元スレッドに知らせられなくても、投稿には答える", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const relays = relayStore();
			const t = setup(async () => reply("了解です"), {
				relays: {
					...relays.store,
					claimReply: async () => {
						throw new Error("D1 is down");
					},
				},
			});

			await t.ingress.message(t.thread, post("U0BOB", "了解です"));

			expect(t.posted).toEqual(["了解です"]);
		});
	});

	it("メンションでスレッドを購読し、メンションを外した投稿を1ターンとして答える", async () => {
		const t = setup(async () => reply("了解です"));
		await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
		expect(t.subscribed()).toBe(true);
		expect(t.turns).toEqual([
			{
				threadId,
				threadUrl: "https://slack.com/archives/C0DEV/p1700000000000100",
				channel: { platform: "slack", channelId: "C0DEV" },
				user: { platform: "slack", userId: "U1" },
				posts: ["直して"],
				origin: "https://agent.example.com",
			},
		]);
		expect(t.posted).toEqual(["了解です"]);
	});

	describe("退出コマンド", () => {
		it("購読中のスレッドで「@agent 退出」と言われたら、購読をやめ、ターンにせずに退出を伝える", async () => {
			const t = setup(async () => reply("了解です"));
			await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
			const leave = post("U1", "<@U0AGENT> 退出", false, true);
			await t.ingress.message(t.thread, leave);
			expect(t.subscribed()).toBe(false);
			expect(t.turns).toHaveLength(1);
			expect(t.posted).toEqual(["了解です", chatWords("ja").left]);
			expect(t.reactions).toContainEqual({
				to: threadId,
				messageId: leave.id,
				emoji: MENTION_REACTION,
			});
		});

		it("まだ購読していないスレッドで「@agent leave」と言われたら、購読せずに退出を伝える", async () => {
			const t = setup(async () => reply("了解です"), { locale: () => "en" });
			await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> Leave!"));
			expect(t.subscribed()).toBe(false);
			expect(t.turns).toEqual([]);
			expect(t.posted).toEqual([chatWords("en").left]);
		});

		it("同じ burst のほかの投稿にも答えない", async () => {
			const t = setup(async () => reply("了解です"));
			await t.ingress.message(
				t.thread,
				post("U1", "<@U0AGENT> 退出。", false, true),
				{ skipped: [post("U2", "これどう思う？")] },
			);
			expect(t.turns).toEqual([]);
			expect(t.posted).toEqual([chatWords("ja").left]);
		});

		it("メンションの無い「退出」や、ほかの言葉が続く投稿はふつうのターンにする", async () => {
			const t = setup(async () => reply("了解です"));
			await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
			await t.ingress.message(t.thread, post("U1", "退出"));
			await t.ingress.message(
				t.thread,
				post("U1", "<@U0AGENT> 退出の手順を教えて", false, true),
			);
			expect(t.subscribed()).toBe(true);
			expect(t.turns.map((turn) => turn.posts)).toEqual([
				["直して"],
				["退出"],
				["退出の手順を教えて"],
			]);
		});

		it("membership が通さない人の退出コマンドは無視する", async () => {
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const t = setup(async () => reply("了解です"), {
				membership: async (user) => user.userId !== "GUEST",
			});
			await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
			await t.ingress.message(
				t.thread,
				post("GUEST", "<@U0AGENT> 退出", false, true),
			);
			expect(t.subscribed()).toBe(true);
			expect(t.posted).toEqual(["了解です"]);
		});

		it("購読をやめられなければ、ログに残してやめられなかったことを伝える", async () => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const t = setup(async () => reply("了解です"), { unsubscribe: "fails" });
			await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
			await t.ingress.message(
				t.thread,
				post("U1", "<@U0AGENT> 退出", false, true),
			);
			expect(t.subscribed()).toBe(true);
			expect(t.posted).toEqual(["了解です", chatWords("ja").leaveFailed]);
			expect(console.error).toHaveBeenCalled();
		});
	});

	it("メンションされた投稿には、答える前に MENTION_REACTION を付ける", async () => {
		const t = setup(async () => {
			expect(t.reactions).toHaveLength(1);
			return reply("了解です");
		});
		const mention = post("U1", "<@U0AGENT> 直して", false, true);
		await t.ingress.mention(t.thread, mention);
		expect(t.reactions[0]).toEqual({
			to: threadId,
			messageId: mention.id,
			emoji: MENTION_REACTION,
		});
	});

	it("返信し終えたら MENTION_REACTION を外して DONE_REACTION を付ける", async () => {
		const t = setup(async () => {
			expect(t.removed).toEqual([]);
			return reply("了解です");
		});
		const mention = post("U1", "<@U0AGENT> 直して", false, true);
		await t.ingress.mention(t.thread, mention);
		expect(t.reactions).toEqual([
			{ to: threadId, messageId: mention.id, emoji: MENTION_REACTION },
			{ to: threadId, messageId: mention.id, emoji: DONE_REACTION },
		]);
		expect(t.removed).toEqual([
			{ to: threadId, messageId: mention.id, emoji: MENTION_REACTION },
		]);
	});

	it("ターンに失敗したら MENTION_REACTION を外して FAILED_REACTION を付ける", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(async () => {
			throw new Error("model is down");
		});
		const mention = post("U1", "<@U0AGENT> 直して", false, true);
		await t.ingress.mention(t.thread, mention);
		expect(t.posted).toEqual([TURN_FAILED_REPLY]);
		expect(t.reactions.map((r) => r.emoji)).toEqual([
			MENTION_REACTION,
			FAILED_REACTION,
		]);
		expect(t.removed.map((r) => r.emoji)).toEqual([MENTION_REACTION]);
	});

	it("返信を投稿できなければ FAILED_REACTION を付ける", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const t = setup(async () => reply("了解です"));
		const failing: ChatThread = {
			...t.thread,
			post: async () => {
				throw new Error("channel_not_found");
			},
		};
		await t.ingress.mention(
			failing,
			post("U1", "<@U0AGENT> 直して", false, true),
		);
		expect(t.reactions.map((r) => r.emoji)).toEqual([
			MENTION_REACTION,
			FAILED_REACTION,
		]);
	});

	it("購読中のスレッドでは、メンションのある投稿にだけリアクションを付ける", async () => {
		const t = setup(async () => reply("了解です"));
		const plain = post("U1", "一つ目");
		const mention = post("U2", "<@U0AGENT> 二つ目", false, true);
		await t.ingress.message(t.thread, mention, { skipped: [plain] });
		await t.ingress.message(t.thread, post("U1", "三つ目"));
		expect(t.reactions).toEqual([
			{ to: threadId, messageId: mention.id, emoji: MENTION_REACTION },
			{ to: threadId, messageId: mention.id, emoji: DONE_REACTION },
		]);
	});

	it("リアクションを付けられなくても、ターンには答える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const t = setup(async () => reply("了解です"), { reaction: "fails" });
		await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
		expect(t.posted).toEqual(["了解です"]);
		expect(console.warn).toHaveBeenCalled();
	});

	it("Worker の origin がまだ分からなければ、ターンに origin を付けない", async () => {
		const t = setup(async () => reply("了解です"), { origin: null });
		await t.ingress.message(t.thread, post("U1", "直して"));
		expect(t.turns[0]).not.toHaveProperty("origin");
	});

	it("Slack のイベントの action_token のうち、いちばん新しい投稿のものをターンに付ける", async () => {
		const t = setup(async () => reply("了解です"));
		const first = { ...post("U1", "一つ目"), raw: { action_token: "old" } };
		const plain = post("U1", "二つ目");
		const mention = {
			...post("U1", "<@U0AGENT> 三つ目", false, true),
			raw: { action_token: "new" },
		};
		await t.ingress.message(t.thread, plain, { skipped: [first] });
		await t.ingress.message(t.thread, mention);
		expect(t.turns.map((turn) => turn.slackActionToken)).toEqual([
			"old",
			"new",
		]);
	});

	it("action_token の無い投稿のターンには slackActionToken を付けない", async () => {
		const t = setup(async () => reply("了解です"));
		await t.ingress.message(t.thread, post("U1", "直して"));
		expect(t.turns[0]).not.toHaveProperty("slackActionToken");
	});

	const SENT = "リンクをあなたにだけ送りました";
	const LINK = "https://agent.example.com/oauth/google/start?state=s";
	const linked = async () => reply(SENT, LINK);
	const unshown = ["unsupported", "fails"] as const;

	it("本人にだけ見せる文は、返事より先に投稿者へ ephemeral で見せ、スレッドには出さない", async () => {
		const t = setup(linked);
		await t.ingress.message(t.thread, post("U1", "Google と連携して"));
		expect(t.sent).toEqual([
			{ to: "ephemeral:U1", markdown: LINK },
			{ to: threadId, markdown: SENT },
		]);
	});

	it.each(unshown)("ephemeral が %s なら DM で送る", async (ephemeral) => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const t = setup(linked, { ephemeral });
		await t.ingress.message(t.thread, post("U1", "Google と連携して"));
		expect(t.sent).toEqual([
			{ to: "slack:DU1:", markdown: LINK },
			{ to: threadId, markdown: SENT },
		]);
	});

	it("ephemeral も DM も送れなければ、中身は出さずに送れなかったことをスレッドに伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(linked, { ephemeral: "fails", dm: "fails" });
		await t.ingress.message(t.thread, post("U1", "Google と連携して"));
		expect(t.sent).toEqual([
			{ to: threadId, markdown: SENT },
			{ to: threadId, markdown: PRIVATE_DELIVERY_FAILED_REPLY },
		]);
		const logged = JSON.stringify([
			...vi.mocked(console.warn).mock.calls,
			...vi.mocked(console.error).mock.calls,
		]);
		expect(logged).not.toContain(LINK);
	});

	it("burst でまとめられた投稿は、同じ人の続きを1ターンにし、agent 自身の投稿は除く", async () => {
		const t = setup(async (turn) =>
			reply(`${turn.user.userId}: ${turn.posts.join(" / ")}`),
		);
		await t.ingress.message(t.thread, post("U2", "三つ目"), {
			skipped: [
				post("U1", "一つ目"),
				post("U1", "二つ目"),
				post("U0AGENT", "agent の返事", true),
			],
		});
		expect(t.posted).toEqual(["U1: 一つ目 / 二つ目", "U2: 三つ目"]);
	});

	it("投稿に付いた画像とファイルは、その投稿者のターンに URL などの記述だけを載せる", async () => {
		const t = setup(async () => reply("了解です"));
		const receipt = {
			...post("U1", "これ経費にして"),
			attachments: [
				{
					type: "image",
					name: "receipt.jpg",
					mimeType: "image/jpeg",
					size: 2048,
					url: "https://files.slack.com/files-pri/T1-F1/receipt.jpg",
					fetchData: async () => new ArrayBuffer(0),
				},
				{ type: "video", name: "clip.mp4", url: "https://files.slack.com/v" },
				{ type: "file", name: "no-url.pdf" },
			],
		};
		await t.ingress.message(t.thread, post("U2", "別の人"), {
			skipped: [
				receipt,
				{
					...post("U1", "もう一枚"),
					attachments: [
						{ type: "file", url: "https://files.slack.com/files-pri/T1-F2/x" },
					],
				},
			],
		});
		expect(t.turns[0].files).toEqual([
			{
				name: "receipt.jpg",
				mimeType: "image/jpeg",
				size: 2048,
				url: "https://files.slack.com/files-pri/T1-F1/receipt.jpg",
				messageId: receipt.id,
			},
			{
				name: "file",
				mimeType: null,
				size: null,
				url: "https://files.slack.com/files-pri/T1-F2/x",
				messageId: expect.any(String),
			},
		]);
		expect(t.turns[1]).not.toHaveProperty("files");
	});

	it("返す文が無ければ投稿しない", async () => {
		const t = setup(async () => reply(null));
		await t.ingress.message(t.thread, post("U1", "ありがとう"));
		expect(t.posted).toEqual([]);
	});

	describe("membership", () => {
		/** Lets every user but `refused` through, recording whom it was asked about. */
		const refusing = (refused: string) => {
			const asked: { user: unknown; location: unknown }[] = [];
			const membership: MembershipCheck = async (user, location) => {
				asked.push({ user, location });
				return user.userId !== refused;
			};
			return { asked, membership };
		};

		it("通らない人のメンションには、リアクションも返事もせず、ターンにもせずにログだけ残す", async () => {
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const { asked, membership } = refusing("U9");
			const t = setup(async () => reply("了解です"), { membership });
			await t.ingress.mention(
				t.thread,
				post("U9", "<@U0AGENT> 直して", false, true),
			);
			expect(asked).toEqual([
				{
					user: { platform: "slack", userId: "U9" },
					location: {
						channel: { platform: "slack", channelId: "C0DEV" },
						url: "https://slack.com/archives/C0DEV/p1700000000000100",
					},
				},
			]);
			expect(t.turns).toEqual([]);
			expect(t.sent).toEqual([]);
			expect(t.reactions).toEqual([]);
			expect(console.info).toHaveBeenCalledWith(expect.stringContaining("U9"));
		});

		it("burst では投稿者の続きごとに確かめ、通る人の投稿にだけ答える", async () => {
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const { asked, membership } = refusing("U9");
			const t = setup(
				async (turn) => reply(`${turn.user.userId}: ${turn.posts.join(" / ")}`),
				{ membership },
			);
			const guest = post("U9", "<@U0AGENT> 二つ目", false, true);
			const member = post("U1", "<@U0AGENT> 三つ目", false, true);
			await t.ingress.message(t.thread, member, {
				skipped: [post("U1", "一つ目"), guest],
			});
			expect(asked.map(({ user }) => user)).toEqual([
				{ platform: "slack", userId: "U1" },
				{ platform: "slack", userId: "U9" },
				{ platform: "slack", userId: "U1" },
			]);
			expect(t.posted).toEqual(["U1: 一つ目", "U1: 三つ目"]);
			expect(t.reactions.map((r) => r.messageId)).toEqual([
				member.id,
				member.id,
			]);
		});

		it("確かめるのに失敗したら、通さずにエラーを残す", async () => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const t = setup(async () => reply("了解です"), {
				membership: async () => {
					throw new Error("ratelimited");
				},
			});
			await t.ingress.message(t.thread, post("U1", "直して"));
			expect(t.turns).toEqual([]);
			expect(t.sent).toEqual([]);
			expect(console.error).toHaveBeenCalled();
		});

		it("通る人には、渡さないときと同じに答える", async () => {
			const { membership } = refusing("U9");
			const t = setup(async () => reply("了解です"), { membership });
			await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
			expect(t.turns).toHaveLength(1);
			expect(t.posted).toEqual(["了解です"]);
		});

		/** A press of a question card's 「任せる」 by `userId`, recording what is told and edited. */
		const press = (userId: string) => {
			const told: string[] = [];
			const event: QuestionActionEvent = {
				actionId: "question:delegate:q1",
				value: JSON.stringify({ kind: "delegate", request: 1, question: "q1" }),
				user: { userId },
				threadId,
				messageId: "1700000000.000200",
				adapter: {
					name: "slack",
					editMessage: async () => {
						told.push("edited");
					},
				},
				thread: {
					post: async (message) => {
						told.push(message);
					},
					postEphemeral: async (_user, message) => {
						told.push(message);
					},
				},
			};
			return { event, told };
		};

		const pressIngress = (membership: MembershipCheck) => {
			const pressed: string[] = [];
			const ingress = new ChatIngress({
				threads: async () => ({
					...idleThread,
					async pressQuestionButton(_payload, user) {
						pressed.push(user.userId);
						return { kind: "unregistered" };
					},
				}),
				poster: () => {
					throw new Error("no poster in this test");
				},
				membership,
			});
			return { ingress, pressed };
		};

		it("通らない人が押したボタンは、スレッドに渡さず何も出さずにログだけ残す", async () => {
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const { asked, membership } = refusing("U9");
			const { ingress, pressed } = pressIngress(membership);
			const { event, told } = press("U9");
			await ingress.action(event);
			expect(asked.map(({ user }) => user)).toEqual([
				{ platform: "slack", userId: "U9" },
			]);
			expect(pressed).toEqual([]);
			expect(told).toEqual([]);
			expect(console.info).toHaveBeenCalledWith(expect.stringContaining("U9"));
		});

		it("通る人が押したボタンは、これまでどおりスレッドに渡す", async () => {
			const { membership } = refusing("U9");
			const { ingress, pressed } = pressIngress(membership);
			await ingress.action(press("U1").event);
			expect(pressed).toEqual(["U1"]);
		});

		/** An ingress whose one question asks for free text, recording who an answer was recorded for. */
		const surveyIngress = (membership: MembershipCheck) => {
			const recorded: string[] = [];
			const survey: Survey = {
				id: 7,
				requester: { platform: "slack", userId: "U1" },
				threadId,
				confirmationMessageId: "1700000000.000200",
				channelId: "C0DEV",
				questionPost: {
					messageId: "1700000000.000300",
					threadId: "slack:C0DEV:1700000000.000300",
				},
				question: "来週の出社日は？",
				answerType: "free_text",
				options: [],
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
			};
			const ingress = new ChatIngress({
				threads: async () => idleThread,
				poster: () => {
					throw new Error("no poster in this test");
				},
				membership,
				surveys: () =>
					({
						desk: {
							answer: async ({ by }: { by: { userId: string } }) => {
								recorded.push(by.userId);
								return {
									kind: "recorded",
									answer: {
										surveyId: 7,
										userId: by.userId,
										choices: null,
										text: "火曜",
										answeredAt: 0,
									},
								};
							},
						},
						store: { find: async () => survey },
					}) as unknown as SurveyIngressDeps,
			});
			const submit = (userId: string) =>
				ingress.submitSurveyAnswer({
					privateMetadata: answerModal({ survey, previous: null })
						.privateMetadata,
					values: { [SURVEY_TEXT_FIELD]: "火曜" },
					user: { userId },
				});
			return { submit, recorded };
		};

		it("通らない人の回答は記録せず、入力を残したまま回答の欄に記録できなかったと出す", async () => {
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const { submit, recorded } = surveyIngress(refusing("U9").membership);
			expect(await submit("U9")).toEqual({
				action: "errors",
				errors: {
					[SURVEY_TEXT_FIELD]: expect.stringContaining("記録できなかった"),
				},
			});
			expect(recorded).toEqual([]);
			expect(await submit("U1")).toBeUndefined();
			expect(recorded).toEqual(["U1"]);
		});

		it("回答した人を確かめるのに失敗したときも、フォームを閉じずに記録できなかったと出す", async () => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			vi.spyOn(console, "info").mockImplementation(() => undefined);
			const { submit, recorded } = surveyIngress(async () => {
				throw new Error("ratelimited");
			});
			expect(await submit("U1")).toMatchObject({ action: "errors" });
			expect(recorded).toEqual([]);
		});
	});

	it("tool が返した posts は、返事のあとに順にスレッドへ投稿し、カードはスレッドに覚えさせる", async () => {
		const sent: { to: string; message: unknown }[] = [];
		const remembered: { requestId: number; messageId: string }[] = [];
		const ingress = new ChatIngress({
			threads: async () => ({
				...idleThread,
				converse: async () => ({
					text: "準備しました",
					ephemeral: null,
					posts: [
						{ kind: "markdown", text: "内容はこちらです" },
						{ kind: "questions", request, questions: [] },
					],
					toolCalls: [],
					card: null,
				}),
				rememberCard: (requestId, messageId) => {
					remembered.push({ requestId, messageId });
				},
			}),
			poster: () => ({
				postMessage: async (to, message) => {
					sent.push({ to, message });
					return { id: `1700000100.00000${sent.length}` };
				},
				editMessage: async () => undefined,
				openDM: async (userId) => `slack:D${userId}:`,
			}),
		});
		const thread: ChatThread = {
			id: threadId,
			post: async (message) => {
				sent.push({ to: threadId, message });
			},
			postEphemeral: async () => null,
			subscribe: async () => undefined,
			unsubscribe: async () => undefined,
			adapter: {
				addReaction: async () => undefined,
				removeReaction: async () => undefined,
			},
		};
		await ingress.message(thread, post("U1", "予約して"));
		expect(sent.map((entry) => entry.to)).toEqual([
			threadId,
			threadId,
			threadId,
		]);
		expect(sent.slice(0, 2).map((entry) => entry.message)).toEqual([
			{ markdown: "準備しました" },
			{ markdown: "内容はこちらです" },
		]);
		expect(sent[2]?.message).not.toHaveProperty("markdown");
		expect(remembered).toEqual([
			{ requestId: request.id, messageId: "1700000100.000003" },
		]);
	});

	it("投稿が失敗すれば1度やり直し、それでも出せなければログに残して残りの投稿を出す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const sent: unknown[] = [];
		const remembered: string[] = [];
		let replyTries = 0;
		let markdownTries = 0;
		const ingress = new ChatIngress({
			threads: async () => ({
				...idleThread,
				converse: async () => ({
					text: "準備しました",
					ephemeral: null,
					posts: [
						{ kind: "markdown", text: "出せない投稿" },
						{ kind: "questions", request, questions: [] },
					],
					toolCalls: [],
					card: null,
				}),
				rememberCard: (_requestId, messageId) => {
					remembered.push(messageId);
				},
			}),
			poster: () => ({
				postMessage: async (_to, message) => {
					if ("markdown" in message) {
						markdownTries += 1;
						throw new Error("rate_limited");
					}
					sent.push(message);
					return { id: "1700000100.000002" };
				},
				editMessage: async () => undefined,
				openDM: async (userId) => `slack:D${userId}:`,
			}),
		});
		const thread: ChatThread = {
			id: threadId,
			post: async (message) => {
				replyTries += 1;
				if (replyTries === 1) {
					throw new Error("internal_error");
				}
				sent.push(message);
			},
			postEphemeral: async () => null,
			subscribe: async () => undefined,
			unsubscribe: async () => undefined,
			adapter: {
				addReaction: async () => undefined,
				removeReaction: async () => undefined,
			},
		};
		await ingress.message(thread, post("U1", "予約して"));
		expect(replyTries).toBe(2);
		expect(markdownTries).toBe(2);
		expect(sent).toHaveLength(2);
		expect(sent[0]).toEqual({ markdown: "準備しました" });
		expect(sent[1]).not.toHaveProperty("markdown");
		expect(remembered).toEqual(["1700000100.000002"]);
		expect(console.error).toHaveBeenCalled();
	});

	it("まとめて届いた投稿のうち、1人目への返事が出せなくても2人目には返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(async (turn) => reply(`${turn.user.userId} への返事`));
		let failing = 2;
		const original = t.thread.post;
		t.thread.post = async (message) => {
			if (message.markdown.startsWith("U1") && failing > 0) {
				failing -= 1;
				throw new Error("internal_error");
			}
			return original(message);
		};
		await t.ingress.message(t.thread, post("U2", "こちらも"), {
			skipped: [post("U1", "お願い")],
		});
		expect(t.posted).toEqual(["U2 への返事"]);
	});

	describe("日程調整のカード", () => {
		const start = Date.UTC(2026, 11, 10, 1, 0);
		const proposal: MeetingProposal = {
			timeZone: "Asia/Tokyo",
			id: 7,
			requestedBy: { platform: "slack", userId: "U1" },
			title: "定例",
			durationMinutes: 60,
			attendees: [{ platform: "slack", userId: "U2" }],
			candidates: [{ start, end: start + 60 * 60 * 1000 }],
			cardMessageId: null,
			status: "proposed",
			scheduledSlot: null,
			calendarEventId: null,
			calendarUrl: null,
			meetUrl: null,
			minutesDoc: false,
			minutesUrl: null,
			minutesSlot: null,
			createdAt: 0,
			updatedAt: 0,
		};

		it("calendar の find_slots が返したカードを投稿し、スレッドに覚えさせる", async () => {
			const sent: unknown[] = [];
			const remembered: { proposalId: number; messageId: string }[] = [];
			const ingress = new ChatIngress({
				threads: async () => ({
					...idleThread,
					converse: async () => ({
						text: null,
						ephemeral: null,
						posts: [{ kind: "meeting", proposal, notes: {} }],
						toolCalls: [],
						card: null,
					}),
					rememberMeetingCard: (proposalId, messageId) => {
						remembered.push({ proposalId, messageId });
					},
				}),
				poster: () => ({
					postMessage: async (_to, message) => {
						sent.push(message);
						return { id: "1700000100.000001" };
					},
					editMessage: async () => undefined,
					openDM: async (userId) => `slack:D${userId}:`,
				}),
			});
			const thread: ChatThread = {
				id: threadId,
				post: async () => undefined,
				postEphemeral: async () => null,
				subscribe: async () => undefined,
				unsubscribe: async () => undefined,
				adapter: {
					addReaction: async () => undefined,
					removeReaction: async () => undefined,
				},
			};
			await ingress.message(thread, post("U1", "来週 U2 と1時間取りたい"));
			expect(sent).toHaveLength(1);
			expect(sent[0]).not.toHaveProperty("markdown");
			expect(remembered).toEqual([
				{ proposalId: 7, messageId: "1700000100.000001" },
			]);
		});

		it("meeting: のボタンはスレッドの pressMeetingButton に回し、カードを書き換える", async () => {
			const pressed: { payload: unknown; userId: string }[] = [];
			const edited: string[] = [];
			const ingress = new ChatIngress({
				threads: async () => ({
					...idleThread,
					async pressMeetingButton(payload, user) {
						pressed.push({ payload, userId: user.userId });
						return { kind: "cancelled", proposal, notes: {} };
					},
				}),
				poster: () => {
					throw new Error("no poster in this test");
				},
			});
			const event: QuestionActionEvent = {
				actionId: "meeting:abort",
				value: JSON.stringify({ kind: "abort", proposalId: 7 }),
				user: { userId: "U1" },
				threadId,
				messageId: "1700000100.000001",
				adapter: {
					name: "slack",
					editMessage: async (_threadId, messageId) => {
						edited.push(messageId);
					},
				},
				thread: {
					post: async () => undefined,
					postEphemeral: async () => undefined,
				},
			};
			await ingress.action(event);
			expect(pressed).toEqual([
				{ payload: { kind: "abort", proposalId: 7 }, userId: "U1" },
			]);
			expect(edited).toEqual(["1700000100.000001"]);
		});
	});

	describe("予定の変更のカード", () => {
		const change: CalendarChange = {
			id: 3,
			timeZone: "Asia/Tokyo",
			operation: "create",
			event: {
				title: "歯医者",
				time: {
					start: Date.parse("2026-12-11T15:00+09:00"),
					end: Date.parse("2026-12-11T16:00+09:00"),
				},
			},
			createdBy: { platform: "slack", userId: "U1" },
			calendarId: "primary",
			eventId: null,
			status: "pending",
			link: null,
			failure: null,
			cardMessageId: null,
			createdAt: 0,
			decidedAt: null,
		};

		it("calendar の予定の変更が返したカードを投稿し、スレッドに覚えさせる", async () => {
			const sent: unknown[] = [];
			const remembered: { changeId: number; messageId: string }[] = [];
			const ingress = new ChatIngress({
				threads: async () => ({
					...idleThread,
					converse: async () => ({
						text: null,
						ephemeral: null,
						posts: [{ kind: "calendar_change", change }],
						toolCalls: [],
						card: null,
					}),
					rememberCalendarChangeCard: (changeId, messageId) => {
						remembered.push({ changeId, messageId });
					},
				}),
				poster: () => ({
					postMessage: async (_to, message) => {
						sent.push(message);
						return { id: "1700000100.000002" };
					},
					editMessage: async () => undefined,
					openDM: async (userId) => `slack:D${userId}:`,
				}),
			});
			const thread: ChatThread = {
				id: threadId,
				post: async () => undefined,
				postEphemeral: async () => null,
				subscribe: async () => undefined,
				unsubscribe: async () => undefined,
				adapter: {
					addReaction: async () => undefined,
					removeReaction: async () => undefined,
				},
			};
			await ingress.message(thread, post("U1", "金曜15時に歯医者を入れて"));
			expect(sent).toEqual([calendarChangeCard(change, "ja")]);
			expect(remembered).toEqual([
				{ changeId: 3, messageId: "1700000100.000002" },
			]);
		});

		it("calendar_change: のボタンはスレッドの pressCalendarChangeButton に回し、カードを書き換える", async () => {
			const pressed: { payload: unknown; userId: string }[] = [];
			const edited: string[] = [];
			const ingress = new ChatIngress({
				threads: async () => ({
					...idleThread,
					async pressCalendarChangeButton(payload, user) {
						pressed.push({ payload, userId: user.userId });
						return {
							kind: "cancelled",
							change: { ...change, status: "cancelled", decidedAt: 1 },
						};
					},
				}),
				poster: () => {
					throw new Error("no poster in this test");
				},
			});
			const event: QuestionActionEvent = {
				actionId: "calendar_change:abort",
				value: JSON.stringify({ kind: "abort", changeId: 3 }),
				user: { userId: "U1" },
				threadId,
				messageId: "1700000100.000002",
				adapter: {
					name: "slack",
					editMessage: async (_threadId, messageId) => {
						edited.push(messageId);
					},
				},
				thread: {
					post: async () => undefined,
					postEphemeral: async () => undefined,
				},
			};
			await ingress.action(event);
			expect(pressed).toEqual([
				{ payload: { kind: "abort", changeId: 3 }, userId: "U1" },
			]);
			expect(edited).toEqual(["1700000100.000002"]);
		});
	});

	it("カードを書き換えられなくても、返事は投稿してターンを終える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const posted: string[] = [];
		const ingress = new ChatIngress({
			threads: async () => ({
				...idleThread,
				converse: async () => ({
					text: "記録しました",
					ephemeral: null,
					posts: [],
					toolCalls: [],
					card: { messageId: "1700000100.000001", request, questions: [] },
				}),
			}),
			poster: () => ({
				postMessage: async () => ({ id: "1700000100.000002" }),
				editMessage: async () => {
					throw new Error("message_not_found");
				},
				openDM: async (userId) => `slack:D${userId}:`,
			}),
		});
		const thread: ChatThread = {
			id: threadId,
			post: async (message) => {
				posted.push(message.markdown);
			},
			postEphemeral: async () => null,
			subscribe: async () => undefined,
			unsubscribe: async () => undefined,
			adapter: {
				addReaction: async () => undefined,
				removeReaction: async () => undefined,
			},
		};
		await ingress.message(thread, post("U1", "古い画面は残して"));
		expect(posted).toEqual(["記録しました"]);
		expect(console.warn).toHaveBeenCalled();
	});

	it("チャンネルへの投稿はスレッドの外、チャンネル直下に出し、その投稿への返信のスレッド ID を返す", async () => {
		const sent: string[] = [];
		const ingress = new ChatIngress({
			threads: async () => idleThread,
			poster: () => ({
				postMessage: async (to) => {
					sent.push(to);
					return { id: "1700000100.000001" };
				},
				editMessage: async () => undefined,
				openDM: async (userId) => `slack:D${userId}:`,
			}),
			env: {} as Env,
		});
		const replies = await ingress.postToChannel(
			{ platform: "slack", channelId: "C0DEV" },
			Card({ title: "t", children: [] }) as CardElement,
		);
		expect(sent).toEqual(["slack:C0DEV:"]);
		expect(replies).toBe("slack:C0DEV:1700000100.000001");
	});

	it("スレッド外からの投稿は、スレッド ID のプラットフォームのアダプタに頼み、表に無いものは断る", async () => {
		const asked: string[] = [];
		const ingress = new ChatIngress({
			threads: async () => idleThread,
			poster: (platform) => {
				asked.push(platform);
				return {
					postMessage: async () => ({ id: "1700000100.000001" }),
					editMessage: async () => undefined,
					openDM: async (userId) => `slack:D${userId}:`,
				};
			},
		});
		await ingress.post(threadId, "リマインダーです");
		expect(asked).toEqual(["slack"]);
		await expect(
			ingress.post("unknown:19:abc@thread.tacv2;messageid=1", "届かない"),
		).rejects.toThrow(/not on a platform the agent talks on/);
		await expect(
			ingress.postToChannel(
				{ platform: "unknown" as Platform, channelId: "123" },
				Card({ title: "t", children: [] }) as CardElement,
			),
		).rejects.toThrow(/not a platform the agent talks on/);
		expect(asked).toEqual(["slack"]);
	});

	it("定期照合で見つかった run の終わりはスレッドに渡して返った文を出し、文の知らせはスレッドの言語で書いて出す", async () => {
		const issue: IssueThreadLink = {
			repo: "acme/app",
			issueNumber: 13,
			threadId,
			parentIssueNumber: 12,
			kind: "child",
		};
		const event: ThreadGitHubEvent = {
			kind: "run_finished",
			deliveryId: "reconcile:501:1",
			repo: "acme/app",
			issueNumber: 13,
			workflow: "issue-worker",
			runId: "501",
			runAttempt: 1,
			runUrl: "https://github.com/acme/app/actions/runs/501",
			conclusion: "failure",
		};
		const received: ThreadGitHubEvent[] = [];
		const posted: unknown[] = [];
		const ingress = new ChatIngress({
			threads: async () => ({
				...idleThread,
				locale: () => "en",
				receiveGitHubEvent: async (_, sent) => {
					received.push(sent);
					return [{ kind: "markdown", text: "#13 stopped" }];
				},
			}),
			poster: () => ({
				postMessage: async (_, message) => {
					posted.push(message);
					return { id: "1700000100.000001" };
				},
				editMessage: async () => undefined,
				openDM: async (userId) => `slack:D${userId}:`,
			}),
		});
		await ingress.deliverReconciled({
			threadId,
			notices: [
				{ kind: "run_finished", issue, event },
				{
					kind: "message",
					reason: "not_started",
					issue,
					text: (locale) =>
						locale === "en"
							? "The workflow has not started"
							: "workflow が起動していません",
				},
			],
		});
		expect(received).toEqual([event]);
		expect(posted).toEqual([
			{ markdown: "#13 stopped" },
			{ markdown: "The workflow has not started" },
		]);
	});

	describe("screenshots の投稿", () => {
		const issue: IssueThreadLink = {
			repo: "acme/app",
			issueNumber: 13,
			threadId,
			parentIssueNumber: 12,
			kind: "child",
		};
		const event: ThreadGitHubEvent = {
			kind: "preview_ready",
			deliveryId: "d-1",
			repo: "acme/app",
			issueNumber: 13,
			prNumber: 20,
			prUrl: "https://github.com/acme/app/pull/20",
			sha: "a".repeat(40),
			environmentUrl: "https://pr-20.preview.example.com",
		};
		const text = "PR #20 のプレビューです";
		const images = [
			{ path: "/", key: "screenshots/acme/app/20/top.png" },
			{ path: "/settings/profile", key: "screenshots/acme/app/20/profile.jpg" },
		];

		/**
		 * An ingress whose thread answers `event` with `post` (by default a screenshots post of `images`), over a
		 * bucket holding `stored` (key → bytes and content type). `failing` keys throw when read.
		 */
		function screenshots(options: {
			stored: Record<string, { bytes: string; contentType?: string }>;
			failing?: string[];
			bucket?: boolean;
			post?: ThreadPost;
		}) {
			const posted: unknown[] = [];
			const remembered: unknown[] = [];
			const ingress = new ChatIngress({
				threads: async () => ({
					...idleThread,
					rememberImages: (...args: unknown[]) => remembered.push(args),
					receiveGitHubEvent: async () => [
						options.post ?? { kind: "screenshots", text, images },
					],
				}),
				poster: () => ({
					postMessage: async (_, message) => {
						posted.push(message);
						return {
							id: "1700000100.000001",
							raw: { uploadedFileIds: ["F1"] },
						};
					},
					editMessage: async () => undefined,
					openDM: async (userId) => `slack:D${userId}:`,
				}),
				...(options.bucket === false
					? {}
					: {
							snapshots: {
								async get(key: string) {
									if (options.failing?.includes(key)) {
										throw new Error("R2 is down");
									}
									const object = options.stored[key];
									if (object === undefined) {
										return null;
									}
									const bytes = new TextEncoder().encode(object.bytes);
									return {
										arrayBuffer: async () => bytes.buffer as ArrayBuffer,
										httpMetadata:
											object.contentType === undefined
												? {}
												: { contentType: object.contentType },
									};
								},
							},
						}),
			});
			return { ingress, posted, remembered };
		}

		const decoded = (data: ArrayBuffer) => new TextDecoder().decode(data);
		const both = {
			[images[0].key]: { bytes: "top", contentType: "image/png" },
			[images[1].key]: { bytes: "profile", contentType: "image/jpeg" },
		};

		it("R2 から読んだ画像を本文と一緒に、ページ順にアップロードする", async () => {
			const t = screenshots({ stored: both });
			await t.ingress.deliverGitHubEvent(issue, event);
			expect(t.posted).toHaveLength(1);
			const message = t.posted[0] as {
				markdown: string;
				files: { data: ArrayBuffer; filename: string; mimeType: string }[];
			};
			expect(message.markdown).toBe(text);
			expect(
				message.files.map((file) => ({ ...file, data: decoded(file.data) })),
			).toEqual([
				{ data: "top", filename: "1-index.png", mimeType: "image/png" },
				{
					data: "profile",
					filename: "2-settings-profile.jpg",
					mimeType: "image/jpeg",
				},
			]);
		});

		it("生成した画像の投稿は、R2 を読まずに、投稿が持つ画像をそのまま投稿が決めたファイル名で、文を付けずにアップロードする", async () => {
			const t = screenshots({
				stored: {},
				bucket: false,
				post: {
					kind: "images",
					use: "general",
					caption: "a cat",
					images: [
						{
							data: new TextEncoder().encode("art"),
							filename: "character-abc.png",
							mimeType: "image/png",
						},
					],
				},
			});
			await t.ingress.deliverGitHubEvent(issue, event);
			const message = t.posted[0] as {
				markdown: string;
				files: { data: ArrayBuffer; filename: string; mimeType: string }[];
			};
			expect(message.markdown).toBe("");
			expect(
				message.files.map((file) => ({ ...file, data: decoded(file.data) })),
			).toEqual([
				{ data: "art", filename: "character-abc.png", mimeType: "image/png" },
			]);
			expect(t.remembered).toEqual([
				[
					[
						{
							name: "character-abc.png",
							mimeType: "image/png",
							size: 3,
							url: "",
							fileId: "F1",
						},
					],
					{ use: "general", caption: "a cat" },
				],
			]);
		});

		it("content type の無い画像は PNG として出す", async () => {
			const t = screenshots({
				stored: {
					[images[0].key]: { bytes: "top" },
					[images[1].key]: { bytes: "profile" },
				},
			});
			await t.ingress.deliverGitHubEvent(issue, event);
			const message = t.posted[0] as { files: { mimeType: string }[] };
			expect(message.files.map((file) => file.mimeType)).toEqual([
				"image/png",
				"image/png",
			]);
		});

		const unreadable = [
			{
				name: "画像の一つが bucket に無い",
				options: { stored: { [images[0].key]: both[images[0].key] } },
			},
			{
				name: "bucket の読み出しが失敗する",
				options: { stored: both, failing: [images[1].key] },
			},
			{ name: "bucket が無い", options: { stored: both, bucket: false } },
		];
		it.each(unreadable)(
			"$name なら、画像は付けずに本文と断り書きだけを投稿する",
			async ({ options }) => {
				vi.spyOn(console, "warn").mockImplementation(() => undefined);
				const t = screenshots(options);
				await t.ingress.deliverGitHubEvent(issue, event);
				expect(t.posted).toEqual([
					{ markdown: `${text}\n\n${SCREENSHOTS_UNAVAILABLE_NOTICE}` },
				]);
			},
		);
	});

	it("ターンが失敗したら、決まった文をスレッドに返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(async () => {
			throw new Error("D1 is down");
		});
		await t.ingress.message(t.thread, post("U1", "直して"));
		expect(t.posted).toEqual([TURN_FAILED_REPLY]);
	});

	it("英語のスレッドでターンが失敗したら、決まった文を英語で返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(
			async () => {
				throw new Error("D1 is down");
			},
			{ locale: () => "en" },
		);
		await t.ingress.message(t.thread, post("U1", "直して"));
		expect(t.posted).toEqual([chatWords("en").turnFailed]);
	});

	it("スレッドの言語を読めないままターンが失敗したら、ターンの投稿の言語で返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const t = setup(
			async () => {
				throw new Error("D1 is down");
			},
			{
				locale: () => {
					throw new Error("D1 is down");
				},
			},
		);
		await t.ingress.message(t.thread, post("U1", "Fix it, please"));
		expect(t.posted).toEqual([chatWords("en").turnFailed]);
	});
});
