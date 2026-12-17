import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import { fakeD1 } from "../d1.test-helper";
import { GmailDraftsError } from "../google/gmail-drafts";
import type { AskRepoOutcome } from "../investigations/dispatch";
import type { InvestigationRecord } from "../investigations/store";
import type { InvestigatorResult } from "../investigations/types";
import type { RepoName } from "../types";
import { postNotNeededDigests } from "./digest";
import {
	advanceOpenMailJobs,
	MAIL_JOB_LEASE_MS,
	MAX_MAIL_JOB_ATTEMPTS,
	MailReplyFlow,
	type MailRepoAsker,
} from "./flow";
import { patrolMailWatches } from "./patrol";
import { D1MailReplyStore } from "./store";
import type {
	FoundMailMessage,
	Mailbox,
	Mailboxes,
	MailCriteria,
	MailMessage,
	MailReplyModel,
	MailReplyPoster,
	MailRequester,
	MailThread,
	MailTriage,
	MailWatch,
	NewMailJob,
	SavedMailDraft,
} from "./types";

const NOW = Date.UTC(2026, 11, 16, 1, 0);
const REPO: RepoName = "acme/app";
const PUBLIC: ChatChannel = { platform: "slack", channelId: "CPUBLIC" };
const PRIVATE: ChatChannel = { platform: "slack", channelId: "CPRIVATE" };
const ALICE: MailRequester = {
	platform: "slack",
	userId: "U1",
	githubLogin: "alice-gh",
};

// Words that stand for the mail's content; none of them may reach D1 or the logs.
const SUBJECT = "注文の CSV 書き出しについて";
const SENDER = "customer@example.com";
const BODY = "注文を CSV で書き出せますか。列を選べますか。";
const SUMMARY = "取引先の担当者が、注文の CSV 書き出しと列の選択を尋ねている。";
const REPLY = "お問い合わせありがとうございます。CSV で書き出せます。";

const RESULT: InvestigatorResult = {
	answer: "注文一覧から CSV で書き出せる。",
	sources: [{ path: "src/orders/export.ts", start_line: 1, end_line: 9 }],
	findings: [
		{
			requirement: "書き出す列を選べる",
			verdict: "needs_development",
			reason: "列は固定",
			sources: [],
		},
	],
};

let sqlite: DatabaseSync;
let clock: number;
let store: D1MailReplyStore;
let gmail: FakeGmail;
let model: FakeModel;
let poster: FakePoster;
let asked: Parameters<MailRepoAsker>[0][];
let askOutcome: (id: string) => AskRepoOutcome;
let investigations: Map<string, InvestigationRecord>;
let flow: MailReplyFlow;
let logged: string[];

// Every provider's mailbox is the one fake; the jobs and watches name the provider they are of.
const mailboxes: Mailboxes = () => gmail;

/** A mailbox; with `webMail` false it has no web mail to link to, as an IMAP one. */
class FakeGmail implements Mailbox {
	threads = new Map<string, MailThread>();
	drafts: { messageId: string; body: string; draft: SavedMailDraft }[] = [];
	found: FoundMailMessage[] = [];
	more = false;
	searches: { criteria: MailCriteria; after: number }[] = [];
	failRead: (threadId: string) => Error | null = () => null;
	failSearch: Error | null = null;
	failSaveAfterSaving: Error | null = null;
	webMail = true;

	async readThread(_user: unknown, threadId: string): Promise<MailThread> {
		const failure = this.failRead(threadId);
		if (failure !== null) {
			throw failure;
		}
		const thread = this.threads.get(threadId);
		if (thread === undefined) {
			throw new GmailDraftsError("messageNotFound", "no such thread");
		}
		return structuredClone(thread);
	}

	async newMessages(
		_user: unknown,
		input: { criteria: MailCriteria; after: number },
	) {
		this.searches.push(input);
		if (this.failSearch !== null) {
			throw this.failSearch;
		}
		return {
			messages: this.found.filter((each) => each.receivedAt >= input.after),
			more: this.more,
		};
	}

	async saveReplyDraft(
		_user: unknown,
		input: { messageId: string; body: string },
	): Promise<SavedMailDraft> {
		const draft = {
			id: `d${this.drafts.length + 1}`,
			url: `https://mail.google.com/mail/?authuser=a#drafts?compose=d${this.drafts.length + 1}`,
		};
		this.drafts.push({ ...input, draft });
		if (this.failSaveAfterSaving !== null) {
			const failure = this.failSaveAfterSaving;
			this.failSaveAfterSaving = null;
			throw failure;
		}
		return draft;
	}

	async findReplyDraft(
		_user: unknown,
		input: { messageId: string },
	): Promise<SavedMailDraft | null> {
		return (
			this.drafts.find((each) => each.messageId === input.messageId)?.draft ??
			null
		);
	}

	async find(): Promise<never> {
		throw new Error("the replies do not search");
	}

	async messageUrl(_user: unknown, messageId: string): Promise<string | null> {
		return this.webMail
			? `https://mail.google.com/mail/?authuser=a#all/${messageId}`
			: null;
	}
}

class FakeModel implements MailReplyModel {
	triages = new Map<string, MailTriage>();
	written: string[] = [];

	async triage(input: { messageId: string }): Promise<MailTriage> {
		const triage = this.triages.get(input.messageId);
		if (triage === undefined) {
			throw new Error(`no triage for ${input.messageId}`);
		}
		return triage;
	}

	async writeReply(input: {
		messageId: string;
		investigationAnswer: string | null;
	}) {
		this.written.push(input.messageId);
		return {
			body: `${REPLY}\n${input.investigationAnswer ?? ""}`,
			checks: ["列の選択は要開発と書いた"],
		};
	}
}

class FakePoster implements MailReplyPoster {
	posts: { where: string; text: string }[] = [];
	failNext = 0;

	async postToChannel(channel: ChatChannel, markdown: string) {
		this.#fail();
		const threadId = `slack:${channel.channelId}:${this.posts.length + 1}`;
		this.posts.push({ where: channel.channelId, text: markdown });
		return threadId;
	}

	async postToThread(threadId: string, markdown: string) {
		this.#fail();
		this.posts.push({ where: threadId, text: markdown });
	}

	in(where: string): string[] {
		return this.posts
			.filter(
				(post) => post.where === where || post.where.includes(`:${where}:`),
			)
			.map((post) => post.text);
	}

	#fail() {
		if (this.failNext > 0) {
			this.failNext--;
			throw new Error("Slack failed");
		}
	}
}

function message(id: string, values: Partial<MailMessage> = {}): MailMessage {
	return {
		id,
		from: SENDER,
		to: "support@acme.example",
		cc: "",
		subject: SUBJECT,
		receivedAt: NOW,
		fromMe: false,
		body: BODY,
		bodyTruncated: false,
		...values,
	};
}

function triage(values: Partial<MailTriage> = {}): MailTriage {
	return {
		needsReply: true,
		productQuestion: true,
		sensitivity: "low",
		summary: SUMMARY,
		repoQuestion: "注文を CSV で書き出せるか。書き出す列を選べるか。",
		...values,
	};
}

function newJob(values: Partial<NewMailJob> = {}): NewMailJob {
	return {
		watchId: null,
		requester: ALICE,
		provider: "gmail",
		messageId: "m1",
		mailThreadId: "t1",
		repo: REPO,
		channel: PUBLIC,
		threadId: null,
		locale: "ja",
		...values,
	};
}

async function watch(values: Partial<MailWatch> = {}): Promise<MailWatch> {
	const added = await store.addWatch({
		owner: ALICE,
		provider: "gmail",
		criteria: { to: ["support@acme.example"] },
		channel: PUBLIC,
		repo: REPO,
		locale: "ja",
	});
	return { ...added, ...values };
}

function settle(
	id: string,
	status: InvestigationRecord["status"],
): InvestigationRecord {
	const record = investigations.get(id);
	if (record === undefined) {
		throw new Error(`no investigation ${id}`);
	}
	const settled = { ...record, status, settledAt: clock };
	investigations.set(id, settled);
	return settled;
}

function onlyInvestigation(): InvestigationRecord {
	const [only, ...rest] = [...investigations.values()];
	if (only === undefined || rest.length > 0) {
		throw new Error(`${investigations.size} investigations were asked`);
	}
	return only;
}

beforeEach(() => {
	const fake = fakeD1();
	sqlite = fake.sqlite;
	clock = NOW;
	let leases = 0;
	store = new D1MailReplyStore(
		fake.db,
		() => clock,
		() => `lease-${++leases}`,
	);
	sqlite
		.prepare(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, ?, 0)",
		)
		.run(ALICE.platform, ALICE.userId, ALICE.githubLogin);
	gmail = new FakeGmail();
	gmail.threads.set("t1", { id: "t1", messages: [message("m1")] });
	model = new FakeModel();
	model.triages.set("m1", triage());
	poster = new FakePoster();
	asked = [];
	investigations = new Map();
	askOutcome = (id) => ({
		kind: "dispatched",
		investigation: investigationOf(id),
		runsUrl: `https://github.com/${REPO}/actions/workflows/investigator.yml`,
	});
	flow = newFlow();
	logged = [];
	for (const level of ["log", "info", "warn", "error"] as const) {
		vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
			logged.push(args.map((arg) => String(arg)).join(" "));
		});
	}
});

afterEach(() => {
	vi.restoreAllMocks();
});

function investigationOf(id: string): InvestigationRecord {
	const record = investigations.get(id);
	if (record === undefined) {
		throw new Error(`no investigation ${id}`);
	}
	return record;
}

function newFlow(): MailReplyFlow {
	return new MailReplyFlow({
		store,
		mailboxes,
		model,
		poster,
		askRepo: async (input) => {
			asked.push(input);
			const id = `${asked.length}`.padStart(32, "0");
			investigations.set(id, {
				id,
				repo: input.repo,
				channel: input.channel,
				threadId: input.threadId,
				locale: input.locale,
				requestedBy: input.requestedBy,
				question: input.question,
				status: "dispatched",
				runUrl: null,
				dispatchedAt: clock,
				settledAt: null,
			});
			return askOutcome(id);
		},
		investigations: {
			find: async (id) => investigations.get(id) ?? null,
		},
		now: () => clock,
		sleep: async () => {},
	});
}

async function answer(id: string): Promise<void> {
	await flow.investigationSettled({
		outcome: "answered",
		investigation: settle(id, "answered"),
		commit: "a".repeat(40),
		result: RESULT,
		runUrl: `https://github.com/${REPO}/actions/runs/1`,
	});
}

async function startAndAdvance(input: Partial<NewMailJob> = {}) {
	const outcome = await flow.start(newJob(input));
	return flow.advance(outcome.job.id);
}

describe("プロダクトへの質問", () => {
	it("見張りのチャンネルに件名と要約を出し、repo を調べ、答えから下書きを 1 つ作ってリンクだけを出す", async () => {
		const found = await watch();
		const waiting = await startAndAdvance({ watchId: found.id });

		expect(waiting).toMatchObject({ status: "investigating", lease: null });
		const [announced] = poster.in("CPUBLIC");
		expect(announced).toContain(SUBJECT);
		expect(announced).toContain(SUMMARY);
		expect(announced).toContain(
			"https://mail.google.com/mail/?authuser=a#all/m1",
		);
		expect(announced).not.toContain(SENDER);
		expect(asked).toEqual([
			expect.objectContaining({
				repo: REPO,
				threadId: waiting?.threadId,
				requestedBy: "alice-gh",
			}),
		]);

		await answer(onlyInvestigation().id);

		const done = await store.findJob(waiting?.id ?? 0);
		expect(done).toMatchObject({
			status: "drafted",
			draft: { id: "d1" },
			investigationAnswer: expect.stringContaining("開発が要る"),
		});
		expect(done?.investigationAnswer).not.toContain("src/orders");
		expect(gmail.drafts).toHaveLength(1);
		expect(gmail.drafts[0]?.body).toContain(REPLY);
		const thread = poster.in(waiting?.threadId ?? "");
		expect(thread.at(-1)).toContain(gmail.drafts[0]?.draft.url);
		expect(thread.at(-1)).toContain("列の選択は要開発と書いた");
		expect(poster.posts.map((post) => post.text).join("\n")).not.toContain(
			REPLY,
		);
	});

	it("プロダクトへの質問でなければ repo に聞かず、スレッドだけから下書きを作る", async () => {
		model.triages.set(
			"m1",
			triage({ productQuestion: false, repoQuestion: null }),
		);
		const found = await watch();

		const done = await startAndAdvance({ watchId: found.id });

		expect(done?.status).toBe("drafted");
		expect(asked).toEqual([]);
		expect(gmail.drafts).toHaveLength(1);
	});

	it("調査に失敗したら下書きを作らず、調べられなかったことをスレッドに出す", async () => {
		const found = await watch();
		const waiting = await startAndAdvance({ watchId: found.id });
		const id = onlyInvestigation().id;

		await flow.investigationSettled({
			outcome: "failed",
			investigation: settle(id, "failed"),
			error: "checkout failed",
			runUrl: `https://github.com/${REPO}/actions/runs/1`,
		});

		expect((await store.findJob(waiting?.id ?? 0))?.status).toBe("failed");
		expect(gmail.drafts).toEqual([]);
		expect(poster.in(waiting?.threadId ?? "").at(-1)).toContain(
			"repo を調べられなかった",
		);
	});

	it("時間切れのあとに答えが届いたら、そこで下書きを作る", async () => {
		const found = await watch();
		const waiting = await startAndAdvance({ watchId: found.id });
		const id = onlyInvestigation().id;
		await flow.investigationSettled({
			outcome: "timed_out",
			investigation: settle(id, "timed_out"),
		});
		expect((await store.findJob(waiting?.id ?? 0))?.status).toBe("failed");

		await answer(id);

		expect((await store.findJob(waiting?.id ?? 0))?.status).toBe("drafted");
		expect(gmail.drafts).toHaveLength(1);
	});

	it("investigator.yml を起動できなければ、理由を出して下書きを作らずに終える", async () => {
		askOutcome = () => ({ kind: "failed", reason: "investigator.yml がない" });
		const found = await watch();

		const done = await startAndAdvance({ watchId: found.id });

		expect(done?.status).toBe("failed");
		expect(poster.in(done?.threadId ?? "").at(-1)).toContain(
			"investigator.yml がない",
		);
		expect(gmail.drafts).toEqual([]);
	});

	it("調査の知らせを取りこぼしても、定期処理が見つけて調べられなかったことを出す", async () => {
		const found = await watch();
		const waiting = await startAndAdvance({ watchId: found.id });
		settle(onlyInvestigation().id, "timed_out");

		clock += 60 * 60 * 1000;
		await advanceOpenMailJobs({ store, flow, now: () => clock });

		expect((await store.findJob(waiting?.id ?? 0))?.status).toBe("failed");
		expect(poster.in(waiting?.threadId ?? "").at(-1)).toContain(
			"repo を調べられなかった",
		);
	});
});

describe("機密", () => {
	it.each(["high", "unsure"] as const)(
		"機密性が %s のメールは非公開チャンネルにだけ出し、repo に聞かず、下書きも作らない",
		async (sensitivity) => {
			model.triages.set("m1", triage({ sensitivity }));
			await store.setConfidentialChannel({
				channel: PRIVATE,
				updatedBy: "admin-gh",
			});
			const found = await watch();

			const done = await startAndAdvance({ watchId: found.id });

			expect(done?.status).toBe("confidential");
			expect(poster.in("CPUBLIC")).toEqual([]);
			expect(asked).toEqual([]);
			expect(gmail.drafts).toEqual([]);
			const [posted, ...rest] = poster.in("CPRIVATE");
			expect(rest).toEqual([]);
			expect(posted).toContain("<@U1>");
			expect(posted).toContain(SUMMARY);
			expect(posted).toContain(
				"https://mail.google.com/mail/?authuser=a#all/m1",
			);
		},
	);

	it("途中で機密になったスレッドの続きは、仕分けが低くても非公開チャンネルにだけ出す", async () => {
		await store.setConfidentialChannel({
			channel: PRIVATE,
			updatedBy: "admin-gh",
		});
		model.triages.set("m1", triage({ sensitivity: "high" }));
		const found = await watch();
		await startAndAdvance({ watchId: found.id });
		gmail.threads.set("t1", {
			id: "t1",
			messages: [message("m1"), message("m2")],
		});
		model.triages.set("m2", triage());

		const done = await startAndAdvance({
			watchId: found.id,
			messageId: "m2",
		});

		expect(done?.status).toBe("confidential");
		expect(poster.in("CPUBLIC")).toEqual([]);
		expect(poster.in("CPRIVATE")).toHaveLength(2);
		expect(asked).toEqual([]);
	});

	it("手動で頼まれたスレッドには Gmail で返信するようにだけ返し、要約は非公開チャンネルに出す", async () => {
		model.triages.set("m1", triage({ sensitivity: "unsure" }));
		await store.setConfidentialChannel({
			channel: PRIVATE,
			updatedBy: "admin-gh",
		});

		const done = await startAndAdvance({ threadId: "slack:CPUBLIC:9" });

		expect(done?.status).toBe("confidential");
		expect(poster.in("slack:CPUBLIC:9")).toEqual([
			"この件は Gmail で直接返信してください。",
		]);
		expect(poster.in("CPRIVATE")).toHaveLength(1);
		expect(asked).toEqual([]);
		expect(gmail.drafts).toEqual([]);
	});

	it("Web で開くリンクの無い接続先なら、メールソフトで返信するよう返し、非公開チャンネルにもリンクを出さない", async () => {
		gmail.webMail = false;
		model.triages.set("m1", triage({ sensitivity: "high" }));
		await store.setConfidentialChannel({
			channel: PRIVATE,
			updatedBy: "admin-gh",
		});

		await startAndAdvance({ provider: "imap", threadId: "slack:CPUBLIC:9" });

		expect(poster.in("slack:CPUBLIC:9")).toEqual([
			"この件はメールソフトで直接返信してください。",
		]);
		const [posted] = poster.in("CPRIVATE");
		expect(posted).toContain("メールソフトで開いてください。");
		expect(posted).not.toContain("https://");
	});
});

describe("Web で開くリンクの無い接続先", () => {
	it("投稿にリンクを出さず、メールソフトで開くよう書く", async () => {
		gmail.webMail = false;
		const found = await watch({ provider: "imap" });

		const waiting = await startAndAdvance({
			watchId: found.id,
			provider: "imap",
		});

		const [announced] = poster.in("CPUBLIC");
		expect(announced).toContain(SUMMARY);
		expect(announced).toContain("メールソフトで開いてください。");
		expect(announced).not.toContain("Gmail");
		expect(announced).not.toContain("https://");
		expect(waiting).toMatchObject({
			provider: "imap",
			status: "investigating",
		});
	});
});

describe("対応が要らないメールと返信済みのメール", () => {
	it("見張りのメールで対応が要らなければ、何も出さずに終える", async () => {
		model.triages.set("m1", triage({ needsReply: false }));
		const found = await watch();

		const done = await startAndAdvance({ watchId: found.id });

		expect(done?.status).toBe("not_needed");
		expect(poster.posts).toEqual([]);
		expect(gmail.drafts).toEqual([]);
	});

	it("手動で頼まれたら、対応が要らないと判断しても返信を書き、そのスレッドには件名だけを出す", async () => {
		model.triages.set(
			"m1",
			triage({ needsReply: false, productQuestion: false, repoQuestion: null }),
		);

		const done = await startAndAdvance({ threadId: "slack:CPUBLIC:9" });

		expect(done?.status).toBe("drafted");
		const thread = poster.in("slack:CPUBLIC:9");
		expect(thread[0]).toContain(SUBJECT);
		expect(thread.join("\n")).not.toContain(SUMMARY);
		expect(thread.join("\n")).not.toContain(SENDER);
		expect(gmail.drafts).toHaveLength(1);
	});

	it("スレッドの最新が自分の送ったメールなら、仕分けずに返信済みとして終える", async () => {
		gmail.threads.set("t1", {
			id: "t1",
			messages: [message("m1"), message("m9", { fromMe: true })],
		});
		const found = await watch();

		const done = await startAndAdvance({ watchId: found.id });

		expect(done).toMatchObject({
			status: "not_needed",
			digestedAt: expect.any(Number),
		});
		expect(poster.posts).toEqual([]);
		expect(model.written).toEqual([]);
	});
});

describe("2 つ作らない", () => {
	it("下書きを保存した直後に落ちても、次の回は Gmail の下書きを見つけて 2 つ目を作らない", async () => {
		model.triages.set(
			"m1",
			triage({ productQuestion: false, repoQuestion: null }),
		);
		gmail.failSaveAfterSaving = new GmailDraftsError("failed", "timeout");
		const found = await watch();

		const first = await startAndAdvance({ watchId: found.id });
		expect(first).toMatchObject({ status: "drafting", attempts: 1 });

		const done = await flow.advance(first?.id ?? 0);

		expect(done).toMatchObject({ status: "drafted", draft: { id: "d1" } });
		expect(gmail.drafts).toHaveLength(1);
		expect(model.written).toEqual(["m1"]);
		expect(poster.in(done?.threadId ?? "").at(-1)).toContain(
			"返信の下書きは Gmail に保存してあります",
		);
	});

	it("処理中の印を残したまま落ちても、期限が過ぎれば別の処理が続け、投稿を繰り返さない", async () => {
		model.triages.set(
			"m1",
			triage({ productQuestion: false, repoQuestion: null }),
		);
		const found = await watch();
		const { job } = await flow.start(newJob({ watchId: found.id }));
		const held = await store.claim({ id: job.id, leaseMs: MAIL_JOB_LEASE_MS });
		expect(held).not.toBeNull();
		expect(await flow.advance(job.id)).toBeNull();

		clock += MAIL_JOB_LEASE_MS + 1;
		const done = await flow.advance(job.id);

		expect(done?.status).toBe("drafted");
		expect(poster.in("CPUBLIC")).toHaveLength(2);
		expect(gmail.drafts).toHaveLength(1);
	});

	it("投稿の途中で落ちたら、スレッドが分からないので 2 度目は出さずに失敗を知らせる", async () => {
		const found = await watch();
		const { job } = await flow.start(newJob({ watchId: found.id }));
		const held = await store.claim({ id: job.id, leaseMs: MAIL_JOB_LEASE_MS });
		await store.beginPost({
			id: job.id,
			lease: held?.lease?.token ?? "",
			post: "summary",
		});
		clock += MAIL_JOB_LEASE_MS + 1;

		const done = await flow.advance(job.id);

		expect(done?.status).toBe("failed");
		expect(poster.in("CPUBLIC")).toEqual([
			expect.stringContaining("続けられませんでした"),
		]);
		expect(asked).toEqual([]);
	});

	it("調査中に同じスレッドの続きが届いたら、前の 1 通は下書きを作らずに終え、新しい方の下書きだけを作る", async () => {
		const found = await watch();
		const older = await startAndAdvance({ watchId: found.id });
		expect(older?.status).toBe("investigating");
		const olderQuestion = onlyInvestigation().id;
		gmail.threads.set("t1", {
			id: "t1",
			messages: [message("m1"), message("m2", { receivedAt: NOW + 1 })],
		});
		model.triages.set(
			"m2",
			triage({ productQuestion: false, repoQuestion: null }),
		);

		const newer = await startAndAdvance({
			watchId: found.id,
			messageId: "m2",
		});
		await answer(olderQuestion);

		expect((await store.findJob(older?.id ?? 0))?.status).toBe("superseded");
		expect(newer).toMatchObject({
			status: "drafted",
			threadId: older?.threadId,
		});
		expect(gmail.drafts.map((each) => each.messageId)).toEqual(["m2"]);
		expect(poster.in(older?.threadId ?? "")).toContainEqual(
			expect.stringContaining("続きが届きました"),
		);
		expect(asked).toHaveLength(1);
	});

	it("手動で頼んだメールが進んでいる間にもう 1 度頼まれても、2 つ目を始めない", async () => {
		const first = await flow.start(newJob({ threadId: "slack:CPUBLIC:9" }));

		const second = await flow.start(newJob({ threadId: "slack:CPUBLIC:9" }));

		expect(second).toEqual({ status: "duplicate", job: first.job });
	});
});

describe("失敗", () => {
	it("1 通の失敗がほかの 1 通を止めない", async () => {
		gmail.threads.set("t2", { id: "t2", messages: [message("m2")] });
		model.triages.set(
			"m2",
			triage({ productQuestion: false, repoQuestion: null }),
		);
		gmail.failRead = (threadId) =>
			threadId === "t1" ? new GmailDraftsError("rateLimited", "429") : null;
		const found = await watch();
		const broken = await flow.start(newJob({ watchId: found.id }));
		const fine = await flow.start(
			newJob({ watchId: found.id, messageId: "m2", mailThreadId: "t2" }),
		);

		clock += 1;
		await advanceOpenMailJobs({ store, flow, now: () => clock });

		expect(await store.findJob(broken.job.id)).toMatchObject({
			status: "received",
			attempts: 1,
			lease: null,
		});
		expect((await store.findJob(fine.job.id))?.status).toBe("drafted");
	});

	it("一時的な失敗が決めた回数を超えたら、仕分け前なら非公開チャンネルにメールへのリンクと失敗を出す", async () => {
		await store.setConfidentialChannel({
			channel: PRIVATE,
			updatedBy: "admin-gh",
		});
		gmail.failRead = () => new GmailDraftsError("rateLimited", "429");
		const found = await watch();
		const { job } = await flow.start(newJob({ watchId: found.id }));

		for (let attempt = 1; attempt < MAX_MAIL_JOB_ATTEMPTS; attempt++) {
			expect((await flow.advance(job.id))?.status).toBe("received");
		}
		expect(poster.posts).toEqual([]);
		const done = await flow.advance(job.id);

		expect(done?.status).toBe("failed");
		expect(poster.in("CPUBLIC")).toEqual([]);
		const [told] = poster.in("CPRIVATE");
		expect(told).toContain("続けられませんでした");
		expect(told).toContain("https://mail.google.com/mail/?authuser=a#all/m1");
	});

	it("仕分けたあとの失敗は、その投稿先のスレッドに出す", async () => {
		model.triages.set(
			"m1",
			triage({ productQuestion: false, repoQuestion: null }),
		);
		const found = await watch();
		const { job } = await flow.start(newJob({ watchId: found.id }));
		model.writeReply = async () => {
			throw new Error("the model failed");
		};

		let done = await flow.advance(job.id);
		while (done?.status === "writing") {
			done = await flow.advance(job.id);
		}

		expect(done?.status).toBe("failed");
		expect(poster.in(done?.threadId ?? "").at(-1)).toContain(
			"続けられませんでした",
		);
	});

	it("Slack への投稿が失敗したら、次の回にその投稿をやり直す", async () => {
		model.triages.set(
			"m1",
			triage({ productQuestion: false, repoQuestion: null }),
		);
		const found = await watch();
		poster.failNext = 1;

		const first = await startAndAdvance({ watchId: found.id });
		expect(first).toMatchObject({ status: "received", attempts: 1 });
		const done = await flow.advance(first?.id ?? 0);

		expect(done?.status).toBe("drafted");
		expect(poster.in("CPUBLIC")).toHaveLength(2);
	});
});

describe("D1 とログ", () => {
	it("どの流れのあとも、D1 とログにメールの件名・差出人・本文・要約・返信が残らない", async () => {
		await store.setConfidentialChannel({
			channel: PRIVATE,
			updatedBy: "admin-gh",
		});
		const found = await watch();
		const waiting = await startAndAdvance({ watchId: found.id });
		await answer(onlyInvestigation().id);
		gmail.threads.set("t2", { id: "t2", messages: [message("m2")] });
		model.triages.set("m2", triage({ sensitivity: "high" }));
		await startAndAdvance({
			watchId: found.id,
			messageId: "m2",
			mailThreadId: "t2",
		});
		gmail.threads.set("t3", { id: "t3", messages: [message("m3")] });
		model.triages.set("m3", triage({ needsReply: false }));
		await startAndAdvance({
			watchId: found.id,
			messageId: "m3",
			mailThreadId: "t3",
		});
		gmail.failRead = () => new GmailDraftsError("rateLimited", SUBJECT);
		gmail.threads.set("t4", { id: "t4", messages: [message("m4")] });
		const failing = await flow.start(
			newJob({ watchId: found.id, messageId: "m4", mailThreadId: "t4" }),
		);
		for (let attempt = 0; attempt < MAX_MAIL_JOB_ATTEMPTS; attempt++) {
			await flow.advance(failing.job.id);
		}
		expect((await store.findJob(waiting?.id ?? 0))?.status).toBe("drafted");

		const rows = JSON.stringify(
			sqlite.prepare("SELECT * FROM mail_jobs").all(),
		);
		const logs = logged.join("\n");
		for (const text of [SUBJECT, SENDER, BODY, SUMMARY, REPLY]) {
			expect(rows).not.toContain(text);
			expect(logs).not.toContain(text);
		}
		expect(logs).toContain("rateLimited");
	});
});

describe("見張りの巡回", () => {
	it("登録した時刻より前に届いたメールには動かず、後のメールだけを受け付ける", async () => {
		clock = NOW + 1000;
		const found = await watch();
		gmail.found = [
			{ id: "m0", threadId: "t0", receivedAt: NOW },
			{ id: "m1", threadId: "t1", receivedAt: NOW + 2000 },
		];

		const report = await patrolMailWatches({
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => true,
			now: () => clock,
		});

		expect(report).toMatchObject({ checked: 1, started: 1 });
		const rows = sqlite
			.prepare("SELECT message_id FROM mail_jobs")
			.all()
			.map((row) => row.message_id);
		expect(rows).toEqual(["m1"]);
		expect(gmail.searches[0]).toEqual({
			criteria: { to: ["support@acme.example"] },
			after: found.createdAt,
		});
	});

	it("前回の確認と重ねて調べ、重なった分は 1 通にしかならない", async () => {
		const found = await watch();
		gmail.found = [{ id: "m1", threadId: "t1", receivedAt: NOW + 10 }];
		const deps = {
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => true,
			now: () => clock,
		};

		clock = NOW + 60_000;
		await patrolMailWatches(deps);
		clock = NOW + 120_000;
		const second = await patrolMailWatches(deps);

		expect(second.started).toBe(0);
		expect(gmail.searches[1]?.after).toBe(found.createdAt);
		expect(sqlite.prepare("SELECT count(*) AS n FROM mail_jobs").get()).toEqual(
			{ n: 1 },
		);
	});

	it("1 回に受け付ける数に上限があり、残りは次の回に受け付ける", async () => {
		await watch();
		gmail.found = Array.from({ length: 25 }, (_, index) => ({
			id: `n${index}`,
			threadId: `tn${index}`,
			receivedAt: NOW + index + 1,
		}));
		const deps = {
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => true,
			now: () => clock,
		};

		clock = NOW + 60_000;
		const first = await patrolMailWatches(deps);
		clock = NOW + 120_000;
		const second = await patrolMailWatches(deps);

		expect([first.started, second.started]).toEqual([20, 5]);
	});

	it("使えなくなった人の見張りと mail を止めたチャンネルの見張りは動かさない", async () => {
		await watch();
		gmail.found = [{ id: "m1", threadId: "t1", receivedAt: NOW + 10 }];

		const report = await patrolMailWatches({
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => false,
			mailEnabledIn: async () => true,
			now: () => clock,
		});
		const off = await patrolMailWatches({
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => false,
			now: () => clock,
		});

		expect([report.skipped, off.skipped]).toEqual([1, 1]);
		expect(gmail.searches).toEqual([]);
	});

	it("止めた見張りは動かさない", async () => {
		const found = await watch();
		await store.stopWatch(found.id, ALICE);
		gmail.found = [{ id: "m1", threadId: "t1", receivedAt: NOW + 10 }];

		await patrolMailWatches({
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => true,
			now: () => clock,
		});

		expect(gmail.searches).toEqual([]);
	});

	it("Google 連携が切れたら登録した人に 1 度だけ知らせ、直ると、また切れたときに知らせる", async () => {
		await watch();
		const deps = {
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => true,
			now: () => clock,
		};
		gmail.failSearch = new GmailDraftsError("notLinked", "no Google link");

		await patrolMailWatches(deps);
		await patrolMailWatches(deps);
		expect(poster.in("CPUBLIC")).toEqual([
			expect.stringContaining("<@U1> Gmail を読めない"),
		]);

		gmail.failSearch = null;
		await patrolMailWatches(deps);
		gmail.failSearch = new GmailDraftsError("readScopeMissing", "no scope");
		await patrolMailWatches(deps);

		expect(poster.in("CPUBLIC")).toHaveLength(2);
	});

	it("1 つの見張りの失敗がほかの見張りを止めない", async () => {
		await watch();
		await store.addWatch({
			owner: ALICE,
			provider: "gmail",
			criteria: { from: ["partner.example"] },
			channel: { platform: "slack", channelId: "COTHER" },
			repo: REPO,
			locale: "ja",
		});
		gmail.found = [{ id: "m1", threadId: "t1", receivedAt: NOW + 10 }];
		let searches = 0;
		const newMessages = gmail.newMessages.bind(gmail);
		gmail.newMessages = async (user, input) => {
			searches++;
			if (searches === 1) {
				throw new GmailDraftsError("failed", "Google failed");
			}
			return newMessages(user, input);
		};

		const report = await patrolMailWatches({
			store,
			mailboxes,
			starter: flow,
			poster,
			mayUseAgent: async () => true,
			mailEnabledIn: async () => true,
			now: () => clock,
		});

		expect(report).toMatchObject({ failed: 1, checked: 1, started: 1 });
	});
});

describe("対応不要のまとめ", () => {
	const gates = {
		mayUseAgent: async () => true,
		mailEnabledIn: async () => true,
	};

	it("前回から対応不要とした件数と件名を、見張りごとに 1 つの投稿にまとめ、次は出さない", async () => {
		model.triages.set("m1", triage({ needsReply: false }));
		gmail.threads.set("t2", {
			id: "t2",
			messages: [message("m2", { subject: "セミナーのご案内 <!channel>" })],
		});
		model.triages.set("m2", triage({ needsReply: false }));
		const found = await watch();
		await startAndAdvance({ watchId: found.id });
		await startAndAdvance({
			watchId: found.id,
			messageId: "m2",
			mailThreadId: "t2",
		});

		const first = await postNotNeededDigests({
			store,
			mailboxes,
			poster,
			...gates,
		});
		const second = await postNotNeededDigests({
			store,
			mailboxes,
			poster,
			...gates,
		});

		expect(first).toEqual({ posted: 1, told: 2, failed: 0 });
		expect(second).toEqual({ posted: 0, told: 0, failed: 0 });
		const [digest, ...rest] = poster.in("CPUBLIC");
		expect(rest).toEqual([]);
		expect(digest).toContain("2 件");
		expect(digest).toContain(SUBJECT);
		expect(digest).toContain("セミナーのご案内 ＜!channel＞");
		expect(digest).not.toContain("<!channel>");
	});

	it("1 件も無ければ何も出さない", async () => {
		await watch();

		const report = await postNotNeededDigests({
			store,
			mailboxes,
			poster,
			...gates,
		});

		expect(report.posted).toBe(0);
		expect(poster.posts).toEqual([]);
	});

	it("投稿に失敗した分は、次のまとめに出す", async () => {
		model.triages.set("m1", triage({ needsReply: false }));
		const found = await watch();
		await startAndAdvance({ watchId: found.id });
		poster.failNext = 1;

		const failed = await postNotNeededDigests({
			store,
			mailboxes,
			poster,
			...gates,
		});
		const again = await postNotNeededDigests({
			store,
			mailboxes,
			poster,
			...gates,
		});

		expect(failed.failed).toBe(1);
		expect(again).toMatchObject({ posted: 1, told: 1 });
	});
});
