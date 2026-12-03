import { expect, it } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import { slackPlatform } from "../chat/platforms/slack";
import {
	FileInputSlackAdapter,
	withFileInputs,
} from "../chat/platforms/slack-file-input";
import {
	alice,
	bob,
	THREAD_ID,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { Env, ThreadFile } from "../types";
import { parseReferenceFields, purposeModal, UPLOAD_FIELD } from "./card";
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
		purpose: null,
		description: "騎士",
		aspect: null,
		references: [{ image: 1, role: "style" }],
		offeredImages: [2],
		requestedBy: alice,
	});
	const session = new ThreadSession({
		env: {} as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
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

it("貼られた画像は、拾われた役割か「使わない」を選んだ状態でフォームに並ぶ", () => {
	const form = setup(3).session.imageRequest(1);
	if (form === null) {
		throw new Error("no form");
	}
	const { children } = purposeModal(form.request, THREAD_ID, form.uses, "ja", {
		images: form.images,
		upload: form.acceptsReferences,
	});
	expect(children.slice(3)).toMatchObject([
		{ id: "reference:1", label: "参照画像: a.png", initialOption: "style" },
		{ id: "reference:2", initialOption: "unused" },
		{ id: "reference_upload", optional: true },
		{ id: "reference_upload_role", initialOption: "subject" },
	]);
});

it("フォームで外した画像は使わず、追加した画像を後ろに足し、描き直しでも使う", () => {
	const { session, store } = setup(3);
	const references = parseReferenceFields({
		"reference:1": "unused",
		"reference:2": "composition",
	});
	expect(references).toEqual([{ image: 2, role: "composition" }]);
	session.chooseImagePurpose(
		1,
		{
			choice: "standing",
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
])("追加したファイルが%s、何も残さず断る", (_, files, max) => {
	const { session, store, images } = setup(max);
	expect(
		session.chooseImagePurpose(
			1,
			{ choice: "standing", uploads: { files, role: "subject" } },
			alice,
		),
	).toMatchObject({ kind: "rejected", field: "references" });
	expect(store.find(1)?.status).toBe("awaiting_details");
	expect(images.recent(9)).toHaveLength(2);
});

it("頼んでいない人の追加は断り、スレッドの画像にも、依頼に関係ない画像の参照にもしない", () => {
	const { session, store, images } = setup(3);
	const details = {
		choice: "standing",
		references: [{ image: 9, role: "style" as const }],
		uploads: { files: [file("c.png")], role: "subject" as const },
	};
	expect(session.chooseImagePurpose(1, details, bob).kind).toBe("rejected");
	expect(images.recent(9)).toHaveLength(2);
	session.chooseImagePurpose(1, details, alice);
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

it("Slack アダプターは views.open にファイル入力を送る", async () => {
	const sent: string[] = [];
	const adapter = new FileInputSlackAdapter(
		{
			botToken: "xoxb-test",
			signingSecret: "secret",
			apiUrl: "http://127.0.0.1:1/",
			webClientOptions: {
				adapter: async (config) => {
					sent.push(String(config.data));
					return {
						data: { ok: true, view: { id: "V1" } },
						status: 200,
						statusText: "OK",
						headers: {},
						config,
						request: { path: "/api/views.open" },
					};
				},
			},
		},
		[UPLOAD_FIELD],
	);
	const form = setup(3).session.imageRequest(1);
	if (form === null) {
		throw new Error("no form");
	}
	await adapter.openModal(
		"T1",
		purposeModal(form.request, THREAD_ID, form.uses, "ja", {
			images: form.images,
			upload: true,
		}),
	);
	expect(sent).toHaveLength(1);
	const view = JSON.parse(new URLSearchParams(sent[0]).get("view") ?? "");
	expect(view.blocks.at(-2)).toMatchObject({
		block_id: UPLOAD_FIELD,
		element: { type: "file_input" },
	});
});
