import { generateKeyPairSync, sign } from "node:crypto";
import {
	Chat,
	Modal,
	type ModalElement,
	Select,
	SelectOption,
	type StateAdapter,
	TextInput,
} from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	discordModal,
	discordModalFiles,
	ModalDiscordAdapter,
} from "./discord-modal";

const keys = generateKeyPairSync("ed25519");
const PUBLIC_KEY = Buffer.from(
	keys.publicKey.export({ format: "jwk" }).x ?? "",
	"base64url",
).toString("hex");

const form = Modal({
	callbackId: "form",
	title: "画像",
	privateMetadata: "meta",
	children: [
		Select({
			id: "role",
			label: "x".repeat(60),
			optional: true,
			initialOption: "a",
			options: [
				SelectOption({ label: "A", value: "a" }),
				SelectOption({ label: "B", value: "b" }),
			],
		}),
		TextInput({ id: "text", label: "何を描くか", multiline: true }),
		TextInput({
			id: "files",
			label: "画像",
			placeholder: "PNG",
			optional: true,
		}),
	],
}) as ModalElement;

function memoryState(): StateAdapter {
	const values = new Map<string, unknown>();
	const lock = { threadId: "t", token: "t", expiresAt: Number.MAX_VALUE };
	return {
		connect: async () => {},
		disconnect: async () => {},
		get: async (key: string) => values.get(key) ?? null,
		set: async (key: string, value: unknown) => {
			values.set(key, value);
		},
		setIfNotExists: async () => true,
		delete: async (key: string) => {
			values.delete(key);
		},
		acquireLock: async () => lock,
		extendLock: async () => true,
		releaseLock: async () => {},
		isSubscribed: async () => false,
		getList: async () => [],
		appendToList: async () => {},
	} as unknown as StateAdapter;
}

async function setup() {
	const adapter = new ModalDiscordAdapter(
		{ botToken: "bot", publicKey: PUBLIC_KEY, applicationId: "11" },
		{ actions: ["image:open"], files: ["files"] },
	);
	const chat = new Chat({
		userName: "agent",
		adapters: { discord: adapter },
		state: memoryState(),
		logger: "silent",
	});
	await chat.initialize();
	const tasks: Promise<unknown>[] = [];
	const send = (interaction: object, key = keys.privateKey) => {
		const body = JSON.stringify(interaction);
		const timestamp = String(Math.floor(Date.now() / 1000));
		return chat.webhooks.discord(
			new Request("https://agent.example.com/webhooks/discord", {
				method: "POST",
				body,
				headers: {
					"X-Signature-Ed25519": sign(
						null,
						Buffer.from(timestamp + body),
						key,
					).toString("hex"),
					"X-Signature-Timestamp": timestamp,
				},
			}),
			{ waitUntil: (task) => tasks.push(task) },
		);
	};
	return { chat, send, tasks };
}

const base = {
	id: "1",
	token: "tok",
	guild_id: "12",
	channel_id: "14",
	channel: { id: "14", type: 11, parent_id: "13" },
	member: { user: { id: "15", username: "alice" } },
};
const press = (action = "image:open") => ({
	...base,
	type: 3,
	message: { id: "16" },
	data: { component_type: 2, custom_id: `${action}\n{"kind":"open"}` },
});
const submit = (custom_id: string) => ({
	...base,
	type: 5,
	data: {
		custom_id,
		components: [
			{
				type: 18,
				component: { type: 3, custom_id: "role", values: ["b"] },
			},
			{ type: 18, component: { type: 4, custom_id: "text", value: "騎士" } },
		],
	},
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("ModalDiscordAdapter", () => {
	it("ボタンへの応答としてモーダルを開き、送信を privateMetadata と値と一緒に渡す", async () => {
		const t = await setup();
		t.chat.onAction(async (event) => {
			await event.openModal(form);
		});
		const submitted = vi.fn();
		t.chat.onModalSubmit("form", async ({ values, privateMetadata, user }) => {
			submitted({ values, privateMetadata, userId: user.userId });
			return undefined;
		});
		const opened = (await (await t.send(press())).json()) as {
			type: number;
			data: { custom_id: string };
		};
		expect(opened.type).toBe(9);
		const closed = await t.send(submit(opened.data.custom_id));
		expect(await closed.json()).toEqual({ type: 6 });
		expect(submitted).toHaveBeenCalledWith({
			values: { role: "b", text: "騎士" },
			privateMetadata: "meta",
			userId: "15",
		});
	});

	it("モーダルを開かないボタンと、対象でないボタンには何も表示しない応答を返す", async () => {
		const t = await setup();
		t.chat.onAction(async () => {});
		for (const action of ["image:open", "image:retry"]) {
			expect(await (await t.send(press(action))).json()).toEqual({ type: 6 });
		}
	});

	it("間に合わなければ先に応答し、後から開こうとした側に失敗を返す", async () => {
		const t = await setup();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		let release = () => {};
		const slow = new Promise<void>((resolve) => {
			release = resolve;
		});
		const failed = vi.fn();
		t.chat.onAction(async (event) => {
			await slow;
			await event.openModal(form).catch(({ code }) => failed(code));
		});
		const response = t.send(press());
		// The timer is set only after the signature is checked, which takes real time.
		await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
		await vi.advanceTimersByTimeAsync(3000);
		expect(await (await response).json()).toEqual({ type: 6 });
		release();
		await Promise.all(t.tasks);
		expect(failed).toHaveBeenCalledWith("timeout");
	});

	it("送信で返ったエラーを、送信した人だけに見せる", async () => {
		const t = await setup();
		t.chat.onModalSubmit("form", async () => ({
			action: "errors",
			errors: { text: "入力してください" },
		}));
		expect(await (await t.send(submit("ctx\nform"))).json()).toEqual({
			type: 4,
			data: {
				content: "入力してください",
				flags: 64,
				allowed_mentions: { parse: [] },
			},
		});
	});

	it("署名が合わないボタンと送信は 401 で断る", async () => {
		const t = await setup();
		const acted = vi.fn();
		t.chat.onAction(acted);
		t.chat.onModalSubmit("form", acted);
		const other = generateKeyPairSync("ed25519").privateKey;
		for (const interaction of [press(), submit("ctx\nform")]) {
			expect((await t.send(interaction, other)).status).toBe(401);
		}
		expect(acted).not.toHaveBeenCalled();
	});
});

describe("discordModal", () => {
	it("選択・入力・ファイルの欄にし、長いラベルは切る", () => {
		expect(discordModal(form, "ctx", ["files"])).toMatchObject({
			custom_id: "ctx\nform",
			components: [
				{
					type: 18,
					label: "x".repeat(45),
					component: {
						type: 3,
						required: false,
						min_values: 0,
						options: [{ value: "a", default: true }, { value: "b" }],
					},
				},
				{ component: { type: 4, style: 2, required: true } },
				{
					description: "PNG",
					component: { type: 19, required: false, max_values: 4 },
				},
			],
		});
	});

	it("5個を超える欄は開かない", () => {
		const children = Array.from({ length: 6 }, (_, n) =>
			TextInput({ id: `t${n}`, label: "t" }),
		);
		expect(() => discordModal({ ...form, children }, "ctx", [])).toThrow(
			"takes 5 components",
		);
	});
});

it("送信されたファイルを、スレッドのファイルとして読む", () => {
	const raw = {
		data: {
			components: [
				{
					type: 18,
					component: { type: 19, custom_id: "files", values: ["9", "8"] },
				},
			],
			resolved: {
				attachments: {
					"9": {
						filename: "a.png",
						content_type: "image/png",
						size: 3,
						url: "https://cdn.discordapp.com/ephemeral-attachments/1/9/a.png",
					},
				},
			},
		},
	};
	expect(discordModalFiles(raw, "files")).toEqual([
		{
			name: "a.png",
			mimeType: "image/png",
			size: 3,
			url: "https://cdn.discordapp.com/ephemeral-attachments/1/9/a.png",
		},
	]);
	expect(discordModalFiles(raw, "other")).toEqual([]);
	expect(discordModalFiles(undefined, "files")).toEqual([]);
});
