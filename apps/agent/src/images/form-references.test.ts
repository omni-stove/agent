import { expect, it } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import { slackPlatform } from "../chat/platforms/slack";
import {
	FileInputSlackAdapter,
	withFileInputs,
} from "../chat/platforms/slack-file-input";
import { fakeD1 } from "../d1.test-helper";
import {
	alice,
	bob,
	THREAD_ID,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { Env, ThreadFile } from "../types";
import { detailsModal, parseReferenceFields, templateModal } from "./card";
import { NEW_TEMPLATE_ACTION, UPLOAD_FIELD, UPLOAD_ROLE_FIELD } from "./fields";
import { ImageRequestStore } from "./store";
import { ThreadImageStore } from "./thread-images";

const file = (name: string, mimeType = "image/png"): ThreadFile => ({
	name,
	mimeType,
	size: 1,
	url: `https://files.slack.com/${name}`,
});

function setup(max: number) {
	const run = threadDatabase();
	const images = new ThreadImageStore(run);
	images.add([file("a.png"), file("b.png")]);
	const store = new ImageRequestStore(run, undefined, () => "ja");
	store.create({
		use: null,
		description: "騎士",
		aspect: null,
		references: [{ image: 1, role: "composition" }],
		offeredImages: [2],
		requestedBy: alice,
	});
	const session = new ThreadSession({
		env: { DB: fakeD1().db } as unknown as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		imageGenerators: {
			character: {
				references: { max },
				generate: async () => ({
					data: new Uint8Array([1]),
					mimeType: "image/png",
				}),
			},
		},
	});
	return { session, store, images };
}

it("貼られた画像は、拾われた役割か「使わない」を選んだ状態でフォームに並ぶ", async () => {
	const form = await setup(3).session.imageRequest(1);
	if (form === null) {
		throw new Error("no form");
	}
	const { children } = detailsModal(form.request, THREAD_ID, "ja", {
		images: form.images,
		upload: form.acceptsReferences,
	});
	expect(children.slice(3)).toMatchObject([
		{
			id: "reference:1",
			label: "参照画像: a.png",
			initialOption: "composition",
		},
		{ id: "reference:2", initialOption: "unused" },
		{ id: "reference_upload", optional: true },
		{
			id: "reference_upload_role",
			optional: true,
			initialOption: undefined,
		},
	]);
});

it("フォームで外した画像は使わず、追加した画像を後ろに足し、描き直しでも使う", async () => {
	const { session, store } = setup(3);
	const references = parseReferenceFields({
		"reference:1": "unused",
		"reference:2": "composition",
	});
	expect(references).toEqual([{ image: 2, role: "composition" }]);
	await session.completeImageRequest(
		1,
		{
			references,
			uploads: { files: [file("c.png")], role: "subject" },
		},
		alice,
	);
	const expected = [
		{ image: 2, role: "composition" },
		{ image: 3, role: "subject" },
	];
	expect(store.find(1)?.references).toEqual(expected);
	store.settle(1, "failed");
	expect(session.retryImageRequest(1, alice)).toMatchObject({
		request: { references: expected },
	});
});

it.each([
	["上限を超えたら", [file("c.png")], 1],
	["画像でなければ", [file("c.pdf", "application/pdf")], 3],
])("追加したファイルが%s、何も残さず断る", async (_, files, max) => {
	const { session, store, images } = setup(max);
	expect(
		await session.completeImageRequest(
			1,
			{ uploads: { files, role: "subject" } },
			alice,
		),
	).toMatchObject({ kind: "rejected", field: "references" });
	expect(store.find(1)?.status).toBe("awaiting_details");
	expect(images.recent(9)).toHaveLength(2);
});

it("頼んでいない人の追加は断り、スレッドの画像にも、依頼に関係ない画像の参照にもしない", async () => {
	const { session, store, images } = setup(3);
	const details = {
		references: [{ image: 9, role: "composition" as const }],
		uploads: { files: [file("c.png")], role: "subject" as const },
	};
	expect((await session.completeImageRequest(1, details, bob)).kind).toBe(
		"rejected",
	);
	expect(images.recent(9)).toHaveLength(2);
	await session.completeImageRequest(1, details, alice);
	expect(store.find(1)?.references).toEqual([{ image: 3, role: "subject" }]);
});

it("Slack のモーダルでは印の入力欄をファイル入力にし、送信された中身を読む", () => {
	const label = { type: "plain_text", text: "追加" };
	const other = { type: "input", block_id: "description", element: {} };
	expect(
		withFileInputs(
			[
				other,
				{
					type: "input",
					block_id: UPLOAD_FIELD,
					label,
					element: { placeholder: label },
				},
			],
			[UPLOAD_FIELD],
		),
	).toMatchObject([
		other,
		{
			label,
			hint: label,
			element: { type: "file_input", action_id: UPLOAD_FIELD },
		},
	]);
	const picked = (value: object) => ({
		view: { state: { values: { [UPLOAD_FIELD]: { [UPLOAD_FIELD]: value } } } },
	});
	expect(
		slackPlatform.modalFiles?.(
			picked({
				files: [
					{
						id: "F1",
						name: "a.png",
						mimetype: "image/png",
						size: 1,
						url_private: "https://files.slack.com/a.png",
					},
				],
			}),
			UPLOAD_FIELD,
		),
	).toEqual([file("a.png")]);
	expect(slackPlatform.modalFiles?.(undefined, UPLOAD_FIELD)).toEqual([]);
});

/** The Slack adapter over a fake Web API, whose `n`-th call (from 0) is answered by `answer`; `sent` are the views. */
async function slackAdapter(
	answer: (n: number) => { status: number; data: object },
) {
	const sent: { url: string; view: { blocks: { block_id: string }[] } }[] = [];
	const adapter = new FileInputSlackAdapter(
		{
			botToken: "xoxb-test",
			signingSecret: "secret",
			apiUrl: "http://127.0.0.1:1/",
			webClientOptions: {
				adapter: async (config) => {
					const { status, data } = answer(sent.length);
					sent.push({
						url: String(config.url),
						view: JSON.parse(
							new URLSearchParams(String(config.data)).get("view") ?? "",
						),
					});
					return {
						data,
						status,
						statusText: "",
						headers: {},
						config,
						request: { path: "/api" },
					};
				},
			},
		},
		{
			files: [UPLOAD_FIELD],
			with: [UPLOAD_ROLE_FIELD],
			buttons: [NEW_TEMPLATE_ACTION],
		},
	);
	const form = await setup(3).session.imageRequest(1);
	if (form === null) {
		throw new Error("no form");
	}
	return {
		sent,
		adapter,
		open: () =>
			adapter.openModal(
				"T1",
				detailsModal(form.request, THREAD_ID, "ja", {
					images: form.images,
					upload: true,
				}),
			),
	};
}

const opened = { status: 200, data: { ok: true, view: { id: "V1" } } };

it("Slack のモーダルは、ファイル欄なしで開いてから、欄を足す", async () => {
	const t = await slackAdapter(() => opened);
	await t.open();
	expect(t.sent.map(({ url }) => url.split("/").at(-1))).toEqual([
		"views.open",
		"views.update",
	]);
	expect(JSON.stringify(t.sent[0])).not.toContain(UPLOAD_FIELD);
	expect(t.sent[1].view.blocks.slice(-2)).toMatchObject([
		{ block_id: UPLOAD_FIELD, element: { type: "file_input" } },
		{ block_id: UPLOAD_ROLE_FIELD },
	]);
	expect(t.sent[1].view).toMatchObject({ callback_id: "image_purpose" });
});

it("登録のボタンは、開くときも差し替えるときも、スレッドを示す値を持つボタンになる", async () => {
	const t = await slackAdapter(() => opened);
	await t.open();
	const button = {
		type: "actions",
		block_id: NEW_TEMPLATE_ACTION,
		elements: [
			{
				type: "button",
				action_id: NEW_TEMPLATE_ACTION,
				text: { type: "plain_text", text: "テンプレートを登録" },
				value: JSON.stringify({ threadId: THREAD_ID, requestId: 1 }),
			},
		],
	};
	for (const { view } of t.sent) {
		expect(view.blocks).toContainEqual(button);
	}
});

it("登録のモーダルは、開いているフォームに重ねる", async () => {
	const t = await slackAdapter(() => opened);
	const below = { threadId: THREAD_ID, requestId: 1, viewId: "V1" };
	await t.adapter.pushModal("T2", templateModal(below, "ja"));
	expect(t.sent).toMatchObject([
		{
			url: expect.stringContaining("views.push"),
			view: {
				callback_id: "image_template",
				private_metadata: JSON.stringify({ m: JSON.stringify(below) }),
			},
		},
	]);
	await t.open();
	expect(t.sent[1]?.url).toContain("views.open");
});

it("開いた後に差し替えたモーダルにも、スレッドを示す情報を残す", async () => {
	const t = await slackAdapter(() => opened);
	await t.adapter.updateModal("V1", {
		type: "modal",
		callbackId: "image_preview",
		title: "x",
		privateMetadata: "meta",
		children: [],
	});
	expect(t.sent[0]).toMatchObject({
		url: expect.stringContaining("views.update"),
		view: { private_metadata: JSON.stringify({ m: "meta" }) },
	});
});

it("欄を足せなければ、開いたまま FileInputError で伝える", async () => {
	const t = await slackAdapter((n) =>
		n === 0
			? opened
			: { status: 200, data: { ok: false, error: "invalid_arguments" } },
	);
	await expect(t.open()).rejects.toMatchObject({
		name: "FileInputError",
		cause: { data: { error: "invalid_arguments" } },
	});
});

it("開く要求は、失敗しても再送せず、最初の失敗を伝える", async () => {
	const t = await slackAdapter(() => ({ status: 500, data: {} }));
	await expect(t.open()).rejects.toMatchObject({ statusCode: 500 });
	expect(t.sent).toHaveLength(1);
});
