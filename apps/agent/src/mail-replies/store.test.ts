import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { RepoName } from "../types";
import { D1MailReplyStore } from "./store";
import type { MailRequester, NewMailJob, NewMailWatch } from "./types";

const NOW = Date.UTC(2026, 11, 16, 1, 0);
const REPO: RepoName = "acme/app";
const ALICE: MailRequester = {
	platform: "slack",
	userId: "U1",
	githubLogin: "alice-gh",
};
const BOB: MailRequester = {
	platform: "slack",
	userId: "U2",
	githubLogin: "bob-gh",
};

let sqlite: DatabaseSync;
let db: D1Database;
let clock: number;
let leases: number;
let store: D1MailReplyStore;

beforeEach(() => {
	({ db, sqlite } = fakeD1());
	clock = NOW;
	leases = 0;
	store = new D1MailReplyStore(
		db,
		() => clock,
		() => `lease-${++leases}`,
	);
	for (const user of [ALICE, BOB]) {
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, ?, 0)",
			)
			.run(user.platform, user.userId, user.githubLogin);
	}
});

function watch(values: Partial<NewMailWatch> = {}) {
	return store.addWatch({
		owner: ALICE,
		provider: "gmail",
		criteria: { to: ["support@example.com"] },
		channel: { platform: "slack", channelId: "C1" },
		repo: REPO,
		locale: "ja",
		...values,
	});
}

function job(values: Partial<NewMailJob> = {}): NewMailJob {
	return {
		watchId: null,
		requester: ALICE,
		provider: "gmail",
		messageId: "m1",
		mailThreadId: "t1",
		repo: REPO,
		channel: { platform: "slack", channelId: "C1" },
		threadId: null,
		locale: "ja",
		...values,
	};
}

describe("watches", () => {
	it("登録した見張りを、確かめていないもの・古く確かめたものの順に並べ、止めたものは外す", async () => {
		const first = await watch();
		const second = await watch({ criteria: { from: ["example.com"] } });
		const third = await watch({ owner: BOB });
		await store.markChecked(first.id, NOW + 10);
		await store.markChecked(third.id, NOW + 5);

		expect((await store.activeWatches()).map((each) => each.id)).toEqual([
			second.id,
			third.id,
			first.id,
		]);
		expect(await store.stopWatch(first.id, BOB)).toBeNull();
		clock = NOW + 20;
		expect(await store.stopWatch(first.id, ALICE)).toMatchObject({
			stoppedAt: NOW + 20,
		});
		expect(await store.stopWatch(first.id, ALICE)).toBeNull();
		expect((await store.watchesOf(ALICE)).map((each) => each.id)).toEqual([
			second.id,
		]);
		expect(await store.findWatch(first.id)).toMatchObject({
			owner: ALICE,
			provider: "gmail",
			criteria: { to: ["support@example.com"] },
			channel: { platform: "slack", channelId: "C1" },
			repo: REPO,
			locale: "ja",
			createdAt: NOW,
			checkedAt: NOW + 10,
		});
	});
});

describe("jobs", () => {
	it("同じ見張りの同じメールは 1 行にしかならず、2 度目は先の行を返す", async () => {
		const { id: watchId } = await watch();
		const { id: otherWatchId } = await watch({
			criteria: { from: ["example.com"] },
		});
		const first = await store.receive(job({ watchId }));
		clock = NOW + 1;
		const again = await store.receive(job({ watchId }));
		const other = await store.receive(job({ watchId: otherWatchId }));

		expect(first).toMatchObject({
			created: true,
			job: { status: "received", watchId, createdAt: NOW },
		});
		expect(again).toEqual({ created: false, job: first.job });
		expect(other.created).toBe(true);
		expect(
			sqlite
				.prepare("SELECT COUNT(*) AS n FROM mail_jobs WHERE watch_id = ?")
				.get(watchId),
		).toEqual({ n: 1 });
	});

	it("手で頼んだメールは、同じものでも頼むたびに受け付ける", async () => {
		const first = await store.receive(job());
		const second = await store.receive(job());
		expect(first.created && second.created).toBe(true);
		expect(second.job.id).not.toBe(first.job.id);
	});

	it("同じ人の同じメールで進行中のもののうち、いちばん新しいものを引き、終わったものと他人のものは引かない", async () => {
		const { id: watchId } = await watch();
		const fromWatch = await store.receive(job({ watchId }));
		const byHand = await store.receive(job());
		await store.receive(job({ requester: BOB, messageId: "m2" }));
		const gmailOf = (messageId: string) =>
			store.openJobFor({ requester: ALICE, provider: "gmail", messageId });

		expect(await gmailOf("m1")).toEqual(byHand.job);
		expect(
			await store.openJobFor({
				requester: ALICE,
				provider: "outlook",
				messageId: "m1",
			}),
		).toBeNull();
		await store.advance({
			id: byHand.job.id,
			from: "received",
			to: "not_needed",
		});
		expect(await gmailOf("m1")).toEqual(fromWatch.job);
		await store.advance({
			id: fromWatch.job.id,
			from: "received",
			to: "failed",
		});
		expect(await gmailOf("m1")).toBeNull();
		expect(await gmailOf("m2")).toBeNull();
	});

	it("同時に進めようとした 2 つのうち、片方だけが進む", async () => {
		const { job: taken } = await store.receive(job());
		const [a, b] = await Promise.all([
			store.advance({ id: taken.id, from: "received", to: "writing" }),
			store.advance({ id: taken.id, from: "received", to: "not_needed" }),
		]);
		expect([a, b].filter((each) => each !== null)).toHaveLength(1);
		const status = (await store.findJob(taken.id))?.status;
		expect(status).toBe(a?.status ?? b?.status);
	});

	it("同時に取ろうとした 2 つのうち片方だけが印を得て、期限が切れるまで他は取れず進められない", async () => {
		const { job: taken } = await store.receive(job());
		const [a, b] = await Promise.all([
			store.claim({ id: taken.id, leaseMs: 60_000 }),
			store.claim({ id: taken.id, leaseMs: 60_000 }),
		]);
		const held = a ?? b;
		expect([a, b].filter((each) => each !== null)).toHaveLength(1);
		expect(held?.lease).toEqual({ token: "lease-1", until: NOW + 60_000 });

		expect(
			await store.advance({ id: taken.id, from: "received", to: "writing" }),
		).toBeNull();
		expect(
			await store.advance({
				id: taken.id,
				from: "received",
				to: "writing",
				lease: "lease-x",
			}),
		).toBeNull();
		const moved = await store.advance({
			id: taken.id,
			from: "received",
			to: "investigating",
			lease: "lease-1",
			changes: {
				threadId: "slack:C1:1.0",
				investigationId: "0123456789abcdef0123456789abcdef",
			},
		});
		expect(moved).toMatchObject({
			status: "investigating",
			threadId: "slack:C1:1.0",
			investigationId: "0123456789abcdef0123456789abcdef",
			lease: { token: "lease-1" },
		});

		clock = NOW + 60_000;
		const stolen = await store.claim({ id: taken.id, leaseMs: 60_000 });
		const token = stolen?.lease?.token ?? "";
		expect(token).toMatch(/^lease-[2-9]$/);
		expect(
			await store.advance({
				id: taken.id,
				from: "investigating",
				to: "writing",
				lease: "lease-1",
			}),
		).toBeNull();
		expect(await store.release({ id: taken.id, lease: "lease-1" })).toBeNull();
		const released = await store.release({ id: taken.id, lease: token });
		expect(released?.lease).toBeNull();
	});

	it("終わった状態に進めると印を外し、下書きを残し、それ以上は取れない", async () => {
		const { job: taken } = await store.receive(job());
		await store.claim({ id: taken.id, leaseMs: 60_000 });
		await store.advance({
			id: taken.id,
			from: "received",
			to: "drafting",
			lease: "lease-1",
		});
		const drafted = await store.advance({
			id: taken.id,
			from: "drafting",
			to: "drafted",
			lease: "lease-1",
			changes: { draft: { id: "r1", url: "https://mail.google.com/x" } },
		});
		expect(drafted).toMatchObject({
			status: "drafted",
			draft: { id: "r1", url: "https://mail.google.com/x" },
			lease: null,
		});
		expect(await store.claim({ id: taken.id, leaseMs: 60_000 })).toBeNull();
	});

	it("調査の id から、それを頼んだメールを引ける", async () => {
		const { job: taken } = await store.receive(job());
		const id = "f".repeat(32);
		await store.advance({
			id: taken.id,
			from: "received",
			to: "investigating",
			changes: { investigationId: id },
		});
		await store.advance({
			id: taken.id,
			from: "investigating",
			to: "writing",
			changes: { investigationAnswer: "CSV で書き出せる。" },
		});
		expect(await store.findJobByInvestigation(id)).toMatchObject({
			id: taken.id,
			investigationAnswer: "CSV で書き出せる。",
		});
		expect(await store.findJobByInvestigation("0".repeat(32))).toBeNull();
	});

	it("同じメールボックスの同じスレッドの、新しいメールより前の進行中のものだけを置き換わったにする", async () => {
		const older = await store.receive(job({ messageId: "m1" }));
		const done = await store.receive(job({ messageId: "m0" }));
		await store.advance({
			id: done.job.id,
			from: "received",
			to: "not_needed",
		});
		const otherThread = await store.receive(
			job({ messageId: "m9", mailThreadId: "t9" }),
		);
		const otherProvider = await store.receive(
			job({ provider: "imap", messageId: "m8" }),
		);
		const bobs = await store.receive(job({ requester: BOB }));
		await store.claim({ id: older.job.id, leaseMs: 60_000 });
		const newer = await store.receive(job({ messageId: "m2" }));

		const superseded = await store.supersede({
			requester: ALICE,
			provider: "gmail",
			mailThreadId: "t1",
			newerId: newer.job.id,
		});

		expect(superseded.map((each) => each.id)).toEqual([older.job.id]);
		expect(superseded[0]?.lease).toBeNull();
		for (const [taken, status] of [
			[done, "not_needed"],
			[otherThread, "received"],
			[otherProvider, "received"],
			[bobs, "received"],
			[newer, "received"],
		] as const) {
			expect((await store.findJob(taken.job.id))?.status).toBe(status);
		}
	});

	it("まとめて知らせていないものを状態で選び、知らせたら 2 度は数えない", async () => {
		const a = await store.receive(job({ messageId: "a" }));
		const b = await store.receive(job({ messageId: "b" }));
		await store.receive(job({ messageId: "c" }));
		for (const taken of [a, b]) {
			await store.advance({
				id: taken.job.id,
				from: "received",
				to: "not_needed",
			});
		}
		const pending = await store.undigested({
			requester: ALICE,
			statuses: ["not_needed", "confidential"],
		});
		expect(pending.map((each) => each.id)).toEqual([a.job.id, b.job.id]);

		clock = NOW + 1;
		expect(await store.markDigested([a.job.id])).toBe(1);
		clock = NOW + 2;
		expect(await store.markDigested([a.job.id, b.job.id])).toBe(1);
		expect((await store.findJob(a.job.id))?.digestedAt).toBe(NOW + 1);
		expect(
			await store.undigested({
				requester: ALICE,
				statuses: ["not_needed"],
			}),
		).toEqual([]);
	});

	it("しばらく動いていない進行中のものだけを、古い順に並べる", async () => {
		const a = await store.receive(job({ messageId: "a" }));
		clock = NOW + 10;
		const b = await store.receive(job({ messageId: "b" }));
		await store.advance({ id: b.job.id, from: "received", to: "failed" });
		clock = NOW + 20;
		await store.receive(job({ messageId: "c" }));
		expect(
			(await store.openJobs({ updatedBefore: NOW + 20, limit: 10 })).map(
				(each) => each.id,
			),
		).toEqual([a.job.id]);
	});

	it("進行中のものを状態で絞って並べる", async () => {
		const a = await store.receive(job({ messageId: "a" }));
		const b = await store.receive(job({ messageId: "b" }));
		await store.advance({ id: b.job.id, from: "received", to: "writing" });
		clock = NOW + 1;
		const ids = async (statuses: ("received" | "writing")[]) =>
			(await store.openJobs({ updatedBefore: clock, limit: 10, statuses })).map(
				(each) => each.id,
			);
		expect(await ids(["writing"])).toEqual([b.job.id]);
		expect(await ids(["received"])).toEqual([a.job.id]);
		expect(await ids([])).toEqual([]);
	});

	it("手動で頼まれたものは、頼まれたスレッドと一緒に受け付ける", async () => {
		const { job: taken } = await store.receive(
			job({ threadId: "slack:C1:1.0" }),
		);
		expect(taken).toMatchObject({
			threadId: "slack:C1:1.0",
			attempts: 0,
			posts: [],
		});
	});

	it("投稿は始める前に印を付け、同じ投稿は 2 度始めず、送れなかったものは印を消す", async () => {
		const { job: taken } = await store.receive(job());
		const held = await store.claim({ id: taken.id, leaseMs: 60_000 });
		const lease = held?.lease?.token ?? "";
		const begin = (post: string) =>
			store.beginPost({ id: taken.id, lease, post });

		expect(await begin("summary")).toBe("begun");
		expect(await begin("summary")).toBe("begun_before");
		expect(await begin("draft")).toBe("begun");
		expect((await store.findJob(taken.id))?.posts).toEqual([
			"summary",
			"draft",
		]);
		await store.forgetPost({ id: taken.id, lease, post: "summary" });
		expect((await store.findJob(taken.id))?.posts).toEqual(["draft"]);
		expect(await begin("summary")).toBe("begun");
		expect(
			await store.beginPost({ id: taken.id, lease: "other", post: "failure" }),
		).toBe("lost");
		await expect(begin("two words")).rejects.toThrow(/post key/);
	});

	it("一時的な失敗を数え、処理中の印を外す", async () => {
		const { job: taken } = await store.receive(job());
		const held = await store.claim({ id: taken.id, leaseMs: 60_000 });
		const lease = held?.lease?.token ?? "";

		expect(await store.recordFailure({ id: taken.id, lease: "other" })).toBe(
			null,
		);
		expect(await store.recordFailure({ id: taken.id, lease })).toMatchObject({
			attempts: 1,
			lease: null,
			status: "received",
		});
	});

	it("同じメールボックスの同じスレッドのものを、状態によらず古い順に返す", async () => {
		const a = await store.receive(job({ messageId: "a" }));
		await store.advance({ id: a.job.id, from: "received", to: "confidential" });
		const b = await store.receive(job({ messageId: "b" }));
		await store.receive(job({ messageId: "c", mailThreadId: "t2" }));
		await store.receive(job({ messageId: "d", requester: BOB }));
		await store.receive(job({ messageId: "e", provider: "outlook" }));
		expect(
			(
				await store.jobsOfThread({
					requester: ALICE,
					provider: "gmail",
					mailThreadId: "t1",
				})
			).map((each) => each.id),
		).toEqual([a.job.id, b.job.id]);
	});
});

describe("unavailable watches", () => {
	it("読めないことは 1 度だけ知らせ、読めたら次にまた知らせる", async () => {
		const first = await watch();
		expect(await store.markUnavailable(first.id, NOW + 1)).toBe(true);
		expect(await store.markUnavailable(first.id, NOW + 2)).toBe(false);
		expect((await store.findWatch(first.id))?.unavailableAt).toBe(NOW + 1);
		await store.markChecked(first.id, NOW + 3);
		expect((await store.findWatch(first.id))?.unavailableAt).toBeNull();
		expect(await store.markUnavailable(first.id, NOW + 4)).toBe(true);
	});
});

describe("confidential channels", () => {
	it("ワークスペースに 1 つを、変えた人の GitHub login と一緒に置き換える", async () => {
		expect(await store.confidentialChannel("slack")).toBeNull();
		await store.setConfidentialChannel({
			channel: { platform: "slack", channelId: "C8" },
			updatedBy: "alice-gh",
		});
		clock = NOW + 1;
		await store.setConfidentialChannel({
			channel: { platform: "slack", channelId: "C9" },
			updatedBy: "bob-gh",
		});
		expect(await store.confidentialChannel("slack")).toEqual({
			channel: { platform: "slack", channelId: "C9" },
			updatedBy: "bob-gh",
			updatedAt: NOW + 1,
		});
		expect(await store.confidentialChannel("discord")).toBeNull();
		expect(await store.clearConfidentialChannel("slack")).toBe(true);
		expect(await store.clearConfidentialChannel("slack")).toBe(false);
	});
});
