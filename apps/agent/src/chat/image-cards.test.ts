import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { detailsModal, imageRequestCard, templateModal } from "../images/card";
import {
	detailsRefusal,
	type FormImage,
	type ImageDetails,
	type ImageRequestOutcome,
	type ImageRequestRecord,
} from "../images/store";
import { imageTemplatesFor } from "../images/templates";
import type {
	ChatUser,
	IssueThreadLink,
	ThreadGitHubEvent,
	ThreadPost,
} from "../types";
import { ChatIngress, type ThreadHandle, type ThreadPoster } from "./ingress";
import { FileInputError } from "./platforms/slack-file-input";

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
		template: null,
		templateDescription: null,
		prompt: null,
		draft: null,
		references: [],
		offeredImages: [],
		status: "awaiting_details",
		requestedBy,
		cardMessageId: "CARD",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

/**
 * An ingress over one thread whose image request is `request`: filling it in and drawing it behave like
 * the thread's store, and everything posted or edited is recorded in `log`.
 */
function setup(
	request: ImageRequestRecord,
	options: {
		background?: boolean;
		acceptsReferences?: boolean;
		images?: FormImage[];
	} = {},
) {
	const log: unknown[] = [];
	let current = request;
	const thread = {
		locale: () => "ja",
		rememberImageCard: (requestId: number, messageId: string) => {
			log.push({ remembered: requestId, messageId });
		},
		imageRequest: () => ({
			request: current,
			images: options.images ?? [],
			acceptsReferences: options.acceptsReferences ?? false,
			templates: [],
			defaultTemplate: null,
		}),
		completeImageRequest: (
			_requestId: number,
			{ template, description, aspect }: ImageDetails,
			user: ChatUser,
		): ImageRequestOutcome => {
			const refusal = detailsRefusal(current, user, "ja");
			if (refusal !== null) {
				return { kind: "rejected", reason: refusal };
			}
			current = {
				...current,
				template: template ?? null,
				status: "drawing",
				...(description === undefined ? {} : { description }),
				...(aspect === undefined ? {} : { aspect }),
			};
			return { kind: "chosen", request: current };
		},
		retryImageRequest: (): ImageRequestOutcome => {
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
	const templates = imageTemplatesFor(
		{ DB: fakeD1().db },
		{ platform: "slack", channelId: "C0DEV" },
	);
	const ingress = new ChatIngress({
		threads: async () => thread,
		poster: () => poster,
		imageTemplates: async () => templates,
		...(options.background === true
			? { background: (task) => background.push(task) }
			: {}),
	});
	return {
		ingress,
		log,
		background,
		poster: async () => poster,
		thread,
		templates,
		current: () => current,
	};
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
	it("モーダルを開くボタンを出す", () => {
		const card = JSON.stringify(imageRequestCard(awaiting(alice), "ja"));
		expect(card).toContain("画像の詳細を入力");
	});

	it("目的が選ばれた後は、何を描いているか・描いたかを示す", () => {
		const drawing = awaiting(alice, {
			template: "turnaround",
			status: "drawing",
		});
		expect(imageRequestCard(drawing, "ja")).toMatchObject({
			title: "キャラクターを描いています",
		});
	});

	it("目的待ちの依頼はカードを投稿してメッセージを覚えさせる", async () => {
		const t = setup(awaiting(alice));
		await t.ingress.deliverGitHubEvent(issue, event);
		expect(t.log).toEqual([
			{
				posted: expect.objectContaining({
					children: [
						expect.objectContaining({
							children: [
								expect.objectContaining({ label: "画像の詳細を入力" }),
							],
						}),
					],
				}),
			},
			{ remembered: 1, messageId: "SENT" },
		]);
	});
});

describe("ChatIngress の画像のボタンとモーダル", () => {
	it("Slack で頼んだ人が「画像の詳細を入力」を押すと、目的のモーダルを開く", async () => {
		const t = setup(awaiting(alice));
		const p = press("slack", "U1", "image:open", {
			kind: "open",
			requestId: 1,
		});
		await t.ingress.action(p.event);
		expect(p.modals).toEqual([
			detailsModal(awaiting(alice), slackThread, "ja"),
		]);
		expect(p.told).toEqual([]);
	});

	it.each([
		[
			"開けなければ",
			Object.assign(new Error("x"), { data: { error: "trigger_expired" } }),
			"内容を決める画面を開けませんでした（trigger_expired）",
		],
		[
			"通信が失敗したら",
			Object.assign(new Error("x"), {
				code: "slack_webapi_http_error",
				statusCode: 500,
			}),
			"内容を決める画面を開けませんでした（slack_webapi_http_error 500）",
		],
		[
			"ファイル欄だけ出せなければ",
			new FileInputError("x", {
				cause: { data: { error: "invalid_arguments" } },
			}),
			"画像を追加する欄を出せませんでした（invalid_arguments）",
		],
	])(
		"モーダルを%s、押した人に理由を伝え、開き直さない",
		async (_, error, reason) => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const t = setup(awaiting(alice), { acceptsReferences: true });
			const p = press("slack", "U1", "image:open", {
				kind: "open",
				requestId: 1,
			});
			const openModal = vi.fn().mockRejectedValue(error);
			await t.ingress.action({ ...p.event, openModal } as typeof p.event);
			expect(openModal).toHaveBeenCalledTimes(1);
			expect(p.told).toEqual([expect.stringContaining(reason)]);
		},
	);

	it("頼んでいない人が押したら、その人にだけ断る", async () => {
		const t = setup(awaiting(alice));
		const p = press("slack", "U2", "image:open", {
			kind: "open",
			requestId: 1,
		});
		await t.ingress.action(p.event);
		expect(p.modals).toEqual([]);
		expect(p.told).toEqual(["内容を決められるのは画像を頼んだ人だけです"]);
	});

	it("Discord では、5個に収まる分だけ参照画像の欄を出す", async () => {
		const childIds = async (images: FormImage[]) => {
			const t = setup(awaiting(discordAlice), {
				acceptsReferences: true,
				images,
			});
			const p = press("discord", "D1", "image:open", {
				kind: "open",
				requestId: 1,
			});
			const openModal = vi.fn();
			await t.ingress.action({ ...p.event, openModal } as typeof p.event);
			const modal: ReturnType<typeof detailsModal> =
				openModal.mock.calls[0]?.[0];
			return modal.children.slice(2).map((child) => "id" in child && child.id);
		};
		const images = [1, 2, 3].map((id) => ({
			id,
			name: `${id}.png`,
			caption: null,
			role: "subject" as const,
		}));
		expect(await childIds([])).toEqual([
			"reference_upload",
			"reference_upload_role",
		]);
		expect(await childIds(images.slice(0, 2))).toEqual([
			"reference:1",
			"reference:2",
		]);
		expect(await childIds(images)).toEqual([]);
	});

	it("Discord の以前のカードで目的のボタンを押すと、カードを描画中にし、描いた画像を投稿してカードを描き終わりにする", async () => {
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
				card: expect.objectContaining({ title: "キャラクターを描いています" }),
			},
			{ posted: { markdown: "描いた画像" } },
			{
				edited: "CARD",
				card: expect.objectContaining({ title: "キャラクターを描きました" }),
			},
		]);
	});

	it("描いた画像を投稿したら、消せるならカードを消し、消せなければ描き終わりにする", async () => {
		const t = setup(awaiting(alice));
		const poster = await t.poster();
		const deleted: unknown[] = [];
		poster.deleteMessage = async (threadId, messageId) => {
			deleted.push([threadId, messageId]);
		};
		const submit = () =>
			t.ingress.submitImageDetails({
				privateMetadata: JSON.stringify({
					threadId: slackThread,
					requestId: 1,
				}),
				values: { description: "a knight" },
				user: { userId: "U1" },
			});
		await submit();
		expect(deleted).toEqual([[slackThread, "CARD"]]);
		expect(t.log.at(-1)).toEqual({ posted: { markdown: "描いた画像" } });

		const failing = setup(awaiting(alice));
		(await failing.poster()).deleteMessage = async () => {
			throw new Error("x");
		};
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await failing.ingress.submitImageDetails({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { description: "a knight" },
			user: { userId: "U1" },
		});
		expect(failing.log.at(-1)).toEqual({
			edited: "CARD",
			card: expect.objectContaining({ title: "キャラクターを描きました" }),
		});
	});

	it("描いた画像の下に「同じプロンプトで描き直す」を出し、押すと描き直して前のボタンを消す", async () => {
		const t = setup(awaiting(alice, { status: "drawn", prompt: "a knight" }));
		const poster = await t.poster();
		const deleted: unknown[] = [];
		poster.deleteMessage = async (_threadId, messageId) => {
			deleted.push(messageId);
		};
		t.thread.drawImageRequest = async () => {
			const request = { ...t.current(), status: "drawn" as const };
			return {
				request,
				posts: [
					{
						kind: "images",
						use: "character",
						caption: "a knight",
						images: [
							{
								data: new Uint8Array([1]),
								filename: "a.png",
								mimeType: "image/png",
							},
						],
						request,
					},
				],
			};
		};
		await t.ingress.action(
			press("slack", "U1", "image:retry", { kind: "retry", requestId: 1 })
				.event,
		);
		const redraw = t.log.find(
			(entry) =>
				typeof entry === "object" &&
				entry !== null &&
				"posted" in entry &&
				JSON.stringify(entry.posted).includes("同じプロンプトで描き直す"),
		);
		expect(redraw).toBeDefined();
		expect(t.log).toContainEqual({ remembered: 1, messageId: "SENT" });
		expect(deleted).toEqual(["CARD"]);
	});

	it("失敗したカードの「描き直す」を押すと、選ばれた目的のまま描いて投稿する", async () => {
		const failed = awaiting(alice, { template: "standing", status: "failed" });
		expect(JSON.stringify(imageRequestCard(failed, "ja"))).toContain(
			"描き直す",
		);
		const t = setup(failed);
		await t.ingress.action(
			press("slack", "U1", "image:retry", { kind: "retry", requestId: 1 })
				.event,
		);
		expect(t.current()).toMatchObject({
			template: "standing",
			status: "drawn",
		});
		expect(t.log).toContainEqual({ posted: { markdown: "描いた画像" } });
	});

	it("モーダルで選ぶと、閉じた後に描いて投稿する", async () => {
		const t = setup(awaiting(alice), { background: true });
		const response = await t.ingress.submitImageDetails({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { template: "template:standing" },
			user: { userId: "U1" },
		});
		expect(response).toBeUndefined();
		expect(t.background).toHaveLength(1);
		await Promise.all(t.background);
		expect(t.current()).toMatchObject({
			template: "standing",
			status: "drawn",
		});
		expect(t.log).toContainEqual({ posted: { markdown: "描いた画像" } });
	});

	it("「プロンプトを作る」で入力内容を下書きに残し、同じモーダルにプロンプトを出し、送信されたプロンプトで描く", async () => {
		const t = setup(awaiting(alice), { background: true });
		const banner = {
			name: "バナー",
			use: null,
			description: "[hair]",
			aspect: null,
		};
		const drafted: ImageDetails[] = [];
		const chosen: ImageDetails[] = [];
		let current = t.current();
		Object.assign(t.thread, {
			imageRequest: () => ({
				request: current,
				images: [],
				acceptsReferences: false,
				templates: [banner],
				defaultTemplate: null,
			}),
			completeImageRequest: (_id: number, details: ImageDetails) => {
				if (details.draft) {
					drafted.push(details);
					const draft = {
						id: 1,
						use: "character" as const,
						description: details.description ?? "",
						aspect: null,
						template: "バナー",
						templateDescription: "[hair]",
						references: [],
						prompt: null as string | null,
					};
					current = {
						...current,
						template: "バナー",
						description: draft.description,
						draft,
					};
					return { kind: "drafted", draft };
				}
				chosen.push(details);
				current = { ...current, status: "drawing", draft: null };
				return { kind: "chosen", request: current };
			},
			writeImageDraft: async () => {
				const draft = current.draft && {
					...current.draft,
					prompt: "silver hair",
				};
				current = { ...current, draft };
				return draft;
			},
		});
		const updateModal = vi.fn(async (_viewId: string, _modal: object) => {});
		const metadata = JSON.stringify({ threadId: slackThread, requestId: 1 });
		const pressSuggest = (template: string) =>
			t.ingress.modalAction({
				actionId: "image:suggest_prompt",
				value: metadata,
				user: { userId: "U1" },
				adapter: { updateModal },
				raw: {
					view: {
						id: "V1",
						state: {
							values: {
								template: {
									template: { selected_option: { value: template } },
								},
								description: { description: { value: "a silver knight" } },
							},
						},
					},
				},
			});

		await pressSuggest("none");
		expect(drafted).toEqual([]);
		expect(JSON.stringify(updateModal.mock.calls[0]?.[1])).toContain(
			"説明のあるテンプレートを選んでください",
		);
		expect(JSON.stringify(updateModal.mock.calls[0]?.[1])).toContain(
			"a silver knight",
		);

		updateModal.mockClear();
		await pressSuggest("template:バナー");
		await Promise.all(t.background);
		expect(drafted).toMatchObject([
			{ template: "バナー", description: "a silver knight" },
		]);
		const [writing, written] = updateModal.mock.calls.map(([, modal]) =>
			JSON.stringify(modal),
		);
		expect(writing).toContain("プロンプトを作っています");
		expect(written).toContain('"initialValue":"silver hair"');
		expect(written).toContain("プロンプトを作り直す");
		expect(t.log).toEqual([]);

		expect(
			await t.ingress.submitImageDetails({
				privateMetadata: metadata,
				values: {
					template: "template:バナー",
					description: "a silver knight",
					"prompt:0": "red hair",
				},
				user: { userId: "U1" },
			}),
		).toBeUndefined();
		expect(chosen).toMatchObject([{ template: "バナー", prompt: "red hair" }]);
		await Promise.all(t.background);
		expect(t.log).toContainEqual({ posted: { markdown: "描いた画像" } });
	});

	it("モーダルで書き直した説明で描き、空白だけなら理由を出して描かない", async () => {
		const submit = (t: ReturnType<typeof setup>, description: string) =>
			t.ingress.submitImageDetails({
				privateMetadata: JSON.stringify({
					threadId: slackThread,
					requestId: 1,
				}),
				values: { template: "template:standing", description, aspect: "auto" },
				user: { userId: "U1" },
			});
		const t = setup(awaiting(alice));
		expect(await submit(t, " ")).toEqual({
			action: "errors",
			errors: { description: "何を描くかを入力してください" },
		});
		expect(t.current().status).toBe("awaiting_details");
		await submit(t, "赤い竜");
		expect(t.current()).toMatchObject({
			description: "赤い竜",
			status: "drawn",
		});
	});

	it("モーダルの形は、頼まれた形か、無ければおまかせを選んだ状態で開く", () => {
		const initial = (request: ImageRequestRecord) =>
			detailsModal(request, slackThread, "ja").children[2];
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
		await t.ingress.submitImageDetails({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { template: "template:standing", aspect: picked },
			user: { userId: "U1" },
		});
		expect(t.current()).toMatchObject({ aspect, status: "drawn" });
	});

	it("モーダルの形が知らない値なら、モーダルに理由を出して描かない", async () => {
		const t = setup(awaiting(alice));
		expect(
			await t.ingress.submitImageDetails({
				privateMetadata: JSON.stringify({
					threadId: slackThread,
					requestId: 1,
				}),
				values: { template: "template:standing", aspect: "round" },
				user: { userId: "U1" },
			}),
		).toEqual({ action: "errors", errors: { aspect: "選べない形です" } });
		expect(t.current().status).toBe("awaiting_details");
	});

	it("モーダルで足した画像の使い方が選ばれていなければ、理由を出して描かない", async () => {
		const t = setup(awaiting(alice), { background: true });
		const submit = (role: string, files: object[]) =>
			t.ingress.submitImageDetails({
				privateMetadata: JSON.stringify({
					threadId: slackThread,
					requestId: 1,
				}),
				values: { template: "template:standing", reference_upload_role: role },
				user: { userId: "U1" },
				raw: {
					view: {
						state: {
							values: { reference_upload: { reference_upload: { files } } },
						},
					},
				},
			});
		const file = {
			id: "F1",
			name: "a.png",
			mimetype: "image/png",
			size: 1,
			url_private: "https://files.slack.com/a.png",
		};
		expect(await submit("", [file])).toEqual({
			action: "errors",
			errors: {
				reference_upload_role: "追加した画像の使い方を選んでください",
			},
		});
		expect(t.current().status).toBe("awaiting_details");
		expect(await submit("", [])).toBeUndefined();
	});

	it("モーダルの選択が通らなければ、モーダルに理由を出して描かない", async () => {
		const t = setup(awaiting(alice), { background: true });
		const response = await t.ingress.submitImageDetails({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { template: "template:standing" },
			user: { userId: "U2" },
		});
		expect(response).toEqual({
			action: "errors",
			errors: { template: "内容を決められるのは画像を頼んだ人だけです" },
		});
		expect(t.background).toEqual([]);
	});
});

describe("フォームからのテンプレートの登録", () => {
	const template = {
		name: "バナー",
		use: null,
		description: "フラット",
		aspect: null,
	};
	const below = { threadId: slackThread, requestId: 1, viewId: "V1" };
	const values = {
		template_name: "バナー",
		template_description: "フラット",
		template_use: "unused",
		template_aspect: "unused",
	};

	it("ボタンを押すと、押されたフォームに重ねて登録のモーダルを開く", async () => {
		const t = setup(awaiting(alice));
		const pushModal = vi.fn(async () => {});
		const pressed = {
			actionId: "image:new_template",
			value: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			triggerId: "T1",
			user: { userId: "U1" },
			adapter: { pushModal },
			raw: { view: { id: "V1" } },
		};
		await t.ingress.modalAction({ ...pressed, actionId: "other" });
		expect(pushModal).not.toHaveBeenCalled();
		await t.ingress.modalAction(pressed);
		expect(pushModal.mock.calls).toEqual([["T1", templateModal(below, "ja")]]);
	});

	it("登録すると、元のフォームを、そのテンプレートを選んだ状態に替え、そのまま描ける", async () => {
		const t = setup(awaiting(alice), { background: true });
		Object.assign(t.thread, {
			imageRequest: () => ({
				request: t.current(),
				images: [],
				acceptsReferences: false,
				templates: [template],
				defaultTemplate: null,
			}),
		});
		const updateModal = vi.fn(async (_viewId: string, _modal: object) => {});
		expect(
			await t.ingress.submitImageTemplate({
				privateMetadata: JSON.stringify(below),
				values,
				user: { userId: "U1" },
				adapter: { updateModal },
			}),
		).toBeUndefined();
		await Promise.all(t.background);
		expect(await t.templates.list()).toEqual([template]);
		expect(updateModal.mock.calls).toMatchObject([
			[
				"V1",
				{
					callbackId: "image_purpose",
					children: [
						{ id: "template:バナー", initialOption: "template:バナー" },
						{ id: "image:new_template" },
						{ id: "description" },
						{ id: "image:suggest_prompt" },
						{ id: "aspect" },
					],
				},
			],
		]);

		await t.ingress.submitImageDetails({
			privateMetadata: JSON.stringify({ threadId: slackThread, requestId: 1 }),
			values: { "template:バナー": "template:バナー", description: "猫" },
			user: { userId: "U1" },
		});
		await Promise.all(t.background);
		expect(t.current()).toMatchObject({ template: "バナー", status: "drawn" });
	});

	it("保存できない名前や空白だけの説明は、その欄に理由を出す", async () => {
		const t = setup(awaiting(alice));
		await t.templates.create({ ...template, name: "バナー" }, alice);
		const submit = (changed: object) =>
			t.ingress.submitImageTemplate({
				privateMetadata: JSON.stringify(below),
				values: { ...values, ...changed },
				user: { userId: "U1" },
			});
		expect(await submit({})).toEqual({
			action: "errors",
			errors: { template_name: expect.stringContaining("もうあります") },
		});
		expect(await submit({ template_description: " " })).toEqual({
			action: "errors",
			errors: { template_description: "画風などの説明を入力してください" },
		});
	});
});
