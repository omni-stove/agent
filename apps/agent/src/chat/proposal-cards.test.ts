import type { DatabaseSync } from "node:sqlite";
import type { CardElement } from "chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { Locale } from "../i18n/locale";
import { PROPOSAL_ACTION_PREFIX } from "../proposals/card";
import { D1ProposalStore } from "../proposals/store";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
} from "../questions/thread.test-helper";
import type { RepoName } from "../types";
import { ChatIngress } from "./ingress";

const REPO: RepoName = "omni-stove/agent";
const THREAD = "slack:C1:1700000000.000011";

let sqlite: DatabaseSync;
let store: D1ProposalStore;
let fake: ReturnType<typeof fakeGitHubOperations>;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	store = new D1ProposalStore(d1.db);
	fake = fakeGitHubOperations();
	sqlite
		.prepare(
			"INSERT INTO proposals (repo, issue_number, platform, channel_id, thread_id, status, created_at) VALUES (?, 11, 'slack', 'C1', ?, 'proposed', 0)",
		)
		.run(REPO, THREAD);
	fake.issues.set(`${REPO}#11`, {
		state: "open",
		closeReason: null,
		labels: ["proposal"],
		title: "通知の再送をまとめる",
		body: "失敗した通知を 1 回の再送にまとめる。",
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function press(
	kind: "adopt" | "reject",
	options: { subscribe?: boolean } = {},
) {
	const told: string[] = [];
	const posts: string[] = [];
	const edited: CardElement[] = [];
	let subscribed = 0;
	const event = {
		actionId: `${PROPOSAL_ACTION_PREFIX}${kind}`,
		value: JSON.stringify({ kind, repo: REPO, issue: 11 }),
		user: { userId: alice.userId },
		threadId: THREAD,
		messageId: "1700000000.000011",
		adapter: {
			name: "slack",
			editMessage: async (
				_threadId: string,
				_messageId: string,
				card: CardElement,
			) => {
				edited.push(card);
			},
		},
		thread: {
			post: async (message: string) => {
				posts.push(message);
			},
			postEphemeral: async (_user: string, message: string) => {
				told.push(message);
			},
			...(options.subscribe === false
				? {}
				: {
						subscribe: async () => {
							subscribed += 1;
						},
					}),
		},
	};
	return { event, told, posts, edited, subscribed: () => subscribed };
}

function ingress(
	options: { proposals?: boolean; locale?: Locale | null } = {},
) {
	const locales: Locale[] = [];
	const chat = new ChatIngress({
		threads: async () => {
			throw new Error("a proposal card's button reaches no thread Agent");
		},
		poster: () => {
			throw new Error("no poster in this test");
		},
		channelLocale: async () => options.locale ?? null,
		...(options.proposals === false
			? {}
			: {
					proposals: (locale: Locale) => {
						locales.push(locale);
						return { store, github: fake.github, users: fakeUsers() };
					},
				}),
	});
	return { chat, locales };
}

function statusOf() {
	return sqlite
		.prepare(
			"SELECT status, decided_by FROM proposals WHERE repo = ? AND issue_number = 11",
		)
		.get(REPO);
}

describe("ChatIngress: 提案のカードのボタン", () => {
	it("「採用」は channel の言葉でカードを描き直し、planner を始める", async () => {
		const { chat, locales } = ingress({ locale: "en" });
		const p = press("adopt");
		await chat.action(p.event);
		expect(locales).toEqual(["en"]);
		expect(statusOf()).toEqual({ status: "adopted", decided_by: "alice-gh" });
		expect(fake.calls).toContainEqual({
			method: "addLabels",
			input: { repo: REPO, issue: 11, labels: ["planning"] },
		});
		expect(JSON.stringify(p.edited[0])).toContain("@alice-gh adopted it");
	});

	it("「不採用」はカードのスレッドを購読して、理由の返信を頼む", async () => {
		const { chat } = ingress();
		const p = press("reject");
		await chat.action(p.event);
		expect(statusOf()).toEqual({ status: "rejecting", decided_by: "alice-gh" });
		expect(p.subscribed()).toBe(1);
		expect(p.posts).toHaveLength(1);
		expect(p.posts[0]).toContain(
			"不採用の理由をこのスレッドに返信してください",
		);
	});

	it("購読できないスレッドでも、不採用にして理由を頼み、ログに残す", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { chat } = ingress();
		const p = press("reject", { subscribe: false });
		await chat.action(p.event);
		expect(statusOf()).toEqual({ status: "rejecting", decided_by: "alice-gh" });
		expect(p.posts).toHaveLength(1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(THREAD));
	});

	it("提案を扱わない ingress では、押されても何も変えない", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const { chat } = ingress({ proposals: false });
		const p = press("adopt");
		await chat.action(p.event);
		expect(statusOf()).toEqual({ status: "proposed", decided_by: null });
		expect(fake.calls).toEqual([]);
		expect(p.edited).toEqual([]);
	});
});
