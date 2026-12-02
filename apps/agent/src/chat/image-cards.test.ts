import { afterEach, describe, expect, it, vi } from "vitest";
import { imageRequestCard, purposeModal } from "../images/card";
import {
	type ChoosePurposeOutcome,
	type ImageRequestRecord,
	purposeRefusal,
} from "../images/store";
import type {
	ChatUser,
	IssueThreadLink,
	ThreadGitHubEvent,
	ThreadPost,
} from "../types";
import { ChatIngress, type ThreadHandle, type ThreadPoster } from "./ingress";

const slackThread = "slack:C0DEV:1700000000.000100";
const discordThread = "discord:G1:C1:T1";

function awaiting(
	requestedBy: ChatUser,
	overrides: Partial<ImageRequestRecord> = {},
): ImageRequestRecord {
	return {
		id: 1,
		use: "character",
		description: "a knight",
		aspect: null,
		purpose: null,
		status: "awaiting_purpose",
		requestedBy,
		cardMessageId: "CARD",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

/**
 * An ingress over one thread whose image request is `request`: picking its purpose and drawing it behave like
 * the thread's store, and everything posted or edited is recorded in `log`.
 */
function setup(
	request: ImageRequestRecord,
	options: { background?: boolean } = {},
) {
	const log: unknown[] = [];
	let current = request;
	const thread = {
		rememberImageCard: (requestId: number, messageId: string) => {
			log.push({ remembered: requestId, messageId });
		},
		imageRequest: () => current,
		chooseImagePurpose: (
			_requestId: number,
			purpose: string,
			user: ChatUser,
			aspect?: ImageRequestRecord["aspect"],
		): ChoosePurposeOutcome => {
			const refusal = purposeRefusal(current, user);
			if (refusal !== null) {
				return { kind: "rejected", reason: refusal };
			}
			current = {
				...current,
				purpose,
				status: "drawing",
				...(aspect === undefined ? {} : { aspect }),
			};
			return { kind: "chosen", request: current };
		},
		retryImageRequest: (): ChoosePurposeOutcome => {
			current = { ...current, status: "drawing" };
			return { kind: "chosen", request: current };
		},
		receiveGitHubEvent: async () => [
			{ kind: "image_request", request: current },
		],
		drawImageRequest: async () => {
			current = { ...current, status: "drawn" };
			const posts: ThreadPost[] = [{ kind: "markdown", text: "描いた画像" }];
			return { request: current, posts };
		},
	} as unknown as ThreadHandle;
	const poster: ThreadPoster = {
		openDM: async (userId) => `slack:D${userId}:`,
		postMessage: async (_threadId, message) => {
			log.push({ posted: message });
			return { id: "SENT" };
		},
		editMessage: async (_threadId, messageId, message) => {
			log.push({ edited: messageId, card: message });
		},
	};
	const background: Promise<unknown>[] = [];
	const ingress = new ChatIngress({
		threads: async () => thread,
		poster: () => poster,
		...(options.background === true
			? { background: (task) => background.push(task) }
			: {}),
	});
	return { ingress, log, background, current: () => current };
}

/** A press of an image card's button by `userId` on `platform`, recording what is told and the modal opened. */
function press(
	platform: "slack" | "discord",
	userId: string,
	actionId: string,
	value: object,
) {
	const told: string[] = [];
	const modals: unknown[] = [];
	const event = {
		actionId,
		value: JSON.stringify(value),
		user: { userId },
		threadId: platform === "slack" ? slackThread : discordThread,
		messageId: "CARD",
		adapter: { name: platform, editMessage: async () => undefined },
		thread: {
			post: async (message: string) => {
				told.push(message);
			},
			postEphemeral: async (_user: string, message: string) => {
				told.push(message);
			},
		},
		...(platform === "slack"
			? {
					openModal: async (modal: unknown) => {
						modals.push(modal);
					},
				}
			: {}),
	};
	return { event, told, modals };
}

const alice: ChatUser = { platform: "slack", userId: "U1" };
const issue: IssueThreadLink = {
	repo: "acme/app",
	issueNumber: 13,
	threadId: slackThread,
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
const discordAlice: ChatUser = { platform: "discord", userId: "D1" };

afterEach(() => {
	vi.restoreAllMocks();
});

describe("画像の目的を選ぶカード", () => {
	it("Slack ではモーダルを開くボタン、Discord では目的ごとのボタンを出す", () => {
		const slack = JSON.stringify(
			imageRequestCard(awaiting(alice), { modal: true }),
		);
		expect(slack).toContain("目的を選ぶ");
		expect(slack).not.toContain("三面図");
		const discord = JSON.stringify(
			imageRequestCard(awaiting(discordAlice), { modal: false }),
		);
		for (const label of ["立ち絵", "三面図", "表情差分", "アイコン"]) {
			expect(discord).toContain(label);
		}
	});

	it("目的が選ばれた後は、何を描いているか・描いたかを示す", () => {
		const drawing = awaiting(alice, {
			purpose: "turnaround",
			status: "drawing",
		});
		expect(imageRequestCard(drawing, { modal: true })).toMatchObject({
			title: "三面図を描いています",
		});
	});

	it("目的待ちの依頼はカードを投稿してメッセージを覚えさせる", async () => {
		const t = setup(awaiting(alice));
		await t.ingress.deliverGitHubEvent(issue, event);
		expect(t.log).toEqual([
			{
				posted: expect.objectContaining({
					title: "キャラクターの画像は何に使いますか",
				}),
			},
			{ remembered: 1, messageId: "SENT" },
		]);
	});
});

describe("ChatIngress の画像のボタンとモーダル", () => {
	it("Slack で頼んだ人が「目的を選ぶ」を押すと、目的のモーダルを開く", async () => {
		const t = setup(awaiting(alice));
		const p = press("slack", "U1", "image:open", {
			kind: "open",
			requestId: 1,
		});
		await t.ingress.action(p.event);
		expect(p.modals).toEqual([purposeModal(awaiting(alice), slackThread)]);
		expect(p.told).toEqual([]);
	});

	it("頼んでいない人が押したら、その人にだけ断る", async () => {
		const t = setup(awaiting(alice));
		const p = press("slack", "U2", "image:open", {
			kind: "open",
			requestId: 1,
		});
		await t.ingress.action(p.event);
		expect(p.modals).toEqual([]);
		expect(p.told).toEqual(["目的を選べるのは画像を頼んだ人だけです"]);
	});

	it("Discord で目的のボタンを押すと、カードを描画中にし、描いた画像を投稿してカードを描き終わりにする", async () => {
		const t = setup(awaiting(discordAlice));
		const p = press("discord", "D1", "image:choose:turnaround", {
			kind: "choose",
			requestId: 1,
			purpose: "turnaround",
		});
		await t.ingress.action(p.event);
		expect(t.log).toEqual([
			{
				edited: "CARD",
				card: expect.objectContaining({ title: "三面図を描いています" }),
			},
			{ posted: { markdown: "描いた画像" } },
			{
				edited: "CARD",
				card: expect.objectContaining({ title: "三面図を描きました" }),
			},
		]);
	});

	it("失敗したカードの「描き直す」を押すと、選ばれた目的のまま描いて投稿する", async () => {
		const failed = awaiting(alice, { purpose: "standing", status: "failed" });
		expect(JSON.stringify(imageRequestCard(failed, { modal: true }))).toContain(
			"描き直す",
		);
		const t = setup(failed);
		await t.ingress.action(
			press("slack", "U1", "image:retry", { kind: "retry", requestId: 1 })
				.event,
		);
		expect(t.current()).toMatchObject({ purpose: "standing", status: "drawn" });
		expect(t.log).toContainEqual({ posted: { markdown: "描いた画像" } });
	});

	it("モーダルで選ぶと、閉じた後に描いて投稿する", async () => {
		const t = setup(awaiting(alice), { background: true });
		const response = await t.ingress.submitImagePurpose({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { purpose: "standing" },
			user: { userId: "U1" },
		});
		expect(response).toBeUndefined();
		expect(t.background).toHaveLength(1);
		await Promise.all(t.background);
		expect(t.current()).toMatchObject({ purpose: "standing", status: "drawn" });
		expect(t.log).toContainEqual({ posted: { markdown: "描いた画像" } });
	});

	it("モーダルの形は、頼まれた形か、無ければおまかせを選んだ状態で開く", () => {
		const initial = (request: ImageRequestRecord) =>
			purposeModal(request, slackThread).children[1];
		expect(initial(awaiting(alice))).toMatchObject({
			id: "aspect",
			initialOption: "auto",
		});
		expect(initial(awaiting(alice, { aspect: "portrait" }))).toMatchObject({
			initialOption: "portrait",
		});
	});

	it.each([
		["landscape", "landscape"],
		["auto", null],
	])("モーダルで選んだ形（%s）で描く", async (picked, aspect) => {
		const t = setup(awaiting(alice, { aspect: "portrait" }));
		await t.ingress.submitImagePurpose({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { purpose: "standing", aspect: picked },
			user: { userId: "U1" },
		});
		expect(t.current()).toMatchObject({ aspect, status: "drawn" });
	});

	it("モーダルの形が知らない値なら、モーダルに理由を出して描かない", async () => {
		const t = setup(awaiting(alice));
		expect(
			await t.ingress.submitImagePurpose({
				privateMetadata: JSON.stringify({
					threadId: slackThread,
					requestId: 1,
				}),
				values: { purpose: "standing", aspect: "round" },
				user: { userId: "U1" },
			}),
		).toEqual({ action: "errors", errors: { aspect: "選べない形です" } });
		expect(t.current().status).toBe("awaiting_purpose");
	});

	it("モーダルの選択が通らなければ、モーダルに理由を出して描かない", async () => {
		const t = setup(awaiting(alice), { background: true });
		const response = await t.ingress.submitImagePurpose({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { purpose: "standing" },
			user: { userId: "U2" },
		});
		expect(response).toEqual({
			action: "errors",
			errors: { purpose: "目的を選べるのは画像を頼んだ人だけです" },
		});
		expect(t.background).toEqual([]);
	});
});
