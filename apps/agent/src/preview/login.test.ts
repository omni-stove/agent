import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ChatIngress,
	type PreviewLoginModals,
	type ThreadHandle,
	type ThreadPoster,
} from "../chat/ingress";
import { ToolError } from "../conversation/errors";
import { postedRejection } from "../conversation/posted-error.test-helper";
import {
	type PreviewLoginInput,
	type PreviewLoginOperation,
	type PreviewLoginToolDeps,
	previewLoginTool,
	type SetPreviewLoginOutput,
} from "../conversation/tools/preview-login";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import type { Locale } from "../i18n/locale";
import type { ChatUser, PreviewLoginPost, ToolContext } from "../types";
import type { AdminCheck } from "../users/admins";
import { D1UserRegistry } from "../users/registry";
import { PREVIEW_LOGIN_OPEN_ACTION } from "./login-card";
import { openLogin, submitLogin } from "./login-desk";
import { D1PreviewLogins, DRAFT_LIFETIME_MS } from "./logins";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const PASSWORD = "hunter2 secret";
const THREAD = "slack:C0DEV:1700000000.000100";
const INPUT: PreviewLoginInput = {
	operation: "set",
	login_path: "/login",
	fields: ["#email", "#password"],
	submit: "button[type=submit]",
	host: "*.app.pages.dev",
};

afterEach(() => {
	vi.restoreAllMocks();
});

/** Calls `preview_login` with `input` (whose `operation` is `set`), and returns the output with the card's post. */
async function setLogin(
	deps: PreviewLoginToolDeps,
	input: PreviewLoginInput,
	context: ToolContext,
): Promise<SetPreviewLoginOutput> {
	const output = await previewLoginTool(deps).run(input, context);
	if (!("posts" in output)) {
		throw new Error("set returned no card");
	}
	return output;
}

/** alice is a registered admin and bob a registered member, over a fresh D1 whose clock `advance` moves. */
function setup(options: { key?: string } = {}) {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
		{ platform: "slack", userId: "U0BOB", githubLogin: "bob-gh" },
	]);
	let time = 1_000;
	const store = new D1PreviewLogins({
		db,
		secret: options.key ?? KEY,
		now: () => time,
	});
	const admins: AdminCheck = async (user) => user.userId === alice.userId;
	const deps = {
		users: new D1UserRegistry({ db }),
		admins,
		store,
		repo: "acme/app" as const,
	};
	const context = (user: ChatUser, locale: Locale = "ja") =>
		({ user, locale, timeZone: "Asia/Tokyo" }) as unknown as ToolContext;
	const prepare = async () => {
		const { posts } = await setLogin(deps, INPUT, context(alice));
		return (posts[0] as PreviewLoginPost).draft;
	};
	return {
		sqlite,
		store,
		deps,
		context,
		prepare,
		advance: (ms: number) => {
			time += ms;
		},
	};
}

describe("preview_login の set", () => {
	it("管理者が頼むと、値を聞かずにカードの下書きを作る。repo を省けばチャンネルの repo", async () => {
		const t = setup();
		const output = await setLogin(
			t.deps,
			{
				...INPUT,
				fields: [" #email ", "#password"],
				host: " *.App.Pages.dev ",
			},
			t.context(alice),
		);
		expect(output.reply).toBe(
			"acme/app のログイン情報の入力欄を用意しました。カードのボタンから値を入力してください",
		);
		const [post] = output.posts;
		expect(post.draft).toMatchObject({
			repo: "acme/app",
			loginPath: "/login",
			selectors: ["#email", "#password"],
			submit: "button[type=submit]",
			host: "*.app.pages.dev",
		});
		await expect(t.store.draft(post.draft.id)).resolves.toEqual(post.draft);
		await expect(t.store.find("acme/app")).resolves.toBeNull();
	});

	it.each<[string, Record<string, unknown>, RegExp]>([
		[
			"別の host を指すパス",
			{ login_path: "//evil.example.com/" },
			/パスとして使えません/,
		],
		["/ で始まらないパス", { login_path: "login" }, /パスとして使えません/],
		["入力欄なし", { fields: [] }, /1つから5つまで/],
		[
			"入力欄が多すぎる",
			{ fields: ["a", "b", "c", "d", "e", "f"] },
			/1つから5つまで/,
		],
		["空のセレクター", { fields: ["#email", " "] }, /空の CSS セレクター/],
		["同じセレクター", { fields: ["#a", "#a"] }, /2回指定/],
		["送信ボタンなし", { submit: " " }, /送信ボタン/],
		["読めない repo", { repo: "not a repo" }, /repo として読めませんでした/],
		["ホストなし", { host: undefined }, /ホストとして使えません/],
		[
			"URL の形のホスト",
			{ host: "https://pr-1.app.pages.dev/" },
			/ホストとして使えません/,
		],
		[
			"ポート付きのホスト",
			{ host: "pr-1.example.com:8443" },
			/ホストとして使えません/,
		],
		["トップレベルだけの接尾辞", { host: "*.dev" }, /ホストとして使えません/],
		[
			"途中に * のあるホスト",
			{ host: "pr-*.example.com" },
			/ホストとして使えません/,
		],
	])("%sは断り、理由はモデルに返す", async (_, change, reason) => {
		const t = setup();
		const run = setLogin(
			t.deps,
			{ ...INPUT, ...change } as PreviewLoginInput,
			t.context(alice),
		);
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(reason);
		await expect(postedRejection(run)).resolves.toBeNull();
	});

	it("管理者でない人と鍵の無いデプロイは、理由をそのまま投稿して断る", async () => {
		const t = setup();
		await expect(
			postedRejection(setLogin(t.deps, INPUT, t.context(bob))),
		).resolves.toMatch(/管理者/);
		const keyless = setup({ key: "" });
		await expect(
			postedRejection(setLogin(keyless.deps, INPUT, t.context(alice))),
		).resolves.toMatch(/PREVIEW_LOGIN_KEY/);
	});

	it("紐付いていないチャンネルで repo を省けば断り、理由はモデルに返す", async () => {
		const t = setup();
		const run = setLogin({ ...t.deps, repo: null }, INPUT, t.context(alice));
		await expect(run).rejects.toThrow(/owner\/name で指定/);
		await expect(postedRejection(run)).resolves.toBeNull();
	});
});

describe("値の入力と保存", () => {
	it("管理者の入力を暗号化して保存し、下書きを消す。値は D1 にそのままは残らない", async () => {
		const t = setup();
		const draft = await t.prepare();
		await expect(
			submitLogin(
				t.deps,
				{
					actor: alice,
					draftId: draft.id,
					values: ["qa@example.com", PASSWORD],
				},
				"ja",
			),
		).resolves.toEqual({ ok: true, repo: "acme/app" });
		await expect(t.store.find("ACME/App")).resolves.toEqual({
			loginPath: "/login",
			fields: { "#email": "qa@example.com", "#password": PASSWORD },
			submit: "button[type=submit]",
			host: "*.app.pages.dev",
		});
		const rows = JSON.stringify(
			t.sqlite.prepare("SELECT * FROM preview_logins").all(),
		);
		expect(rows).not.toContain(PASSWORD);
		expect(rows).toContain("alice-gh");
		await expect(t.store.draft(draft.id)).resolves.toBeNull();
		await expect(
			submitLogin(
				t.deps,
				{ actor: alice, draftId: draft.id, values: ["x", "y"] },
				"ja",
			),
		).resolves.toMatchObject({
			ok: false,
			reason: expect.stringMatching(/期限/),
		});
	});

	it("管理者でない人・空の値・期限切れの下書きは保存しない", async () => {
		const t = setup();
		const draft = await t.prepare();
		const submit = (actor: ChatUser, values: string[]) =>
			submitLogin(t.deps, { actor, draftId: draft.id, values }, "ja");
		await expect(submit(bob, ["a", "b"])).resolves.toMatchObject({ ok: false });
		await expect(submit(alice, ["a", ""])).resolves.toMatchObject({
			ok: false,
			reason: "すべての入力欄に値を入れてください",
		});
		t.advance(DRAFT_LIFETIME_MS);
		await expect(
			openLogin(t.deps, { actor: alice, draftId: draft.id }, "ja"),
		).resolves.toMatchObject({
			ok: false,
			reason: expect.stringMatching(/期限/),
		});
		await expect(t.store.find("acme/app")).resolves.toBeNull();
	});

	it("preview_login の remove で消すと、無いものは断る", async () => {
		const t = setup();
		await t.store.save(
			"acme/app",
			{
				loginPath: "/login",
				fields: { "#p": PASSWORD },
				submit: "b",
				host: "pr-1.example.com",
			},
			"alice-gh",
		);
		const tool = previewLoginTool(t.deps);
		await expect(
			tool.run({ operation: "remove" }, t.context(alice, "en")),
		).resolves.toEqual({
			reply:
				"Removed the preview sign-in of acme/app. Its next previews are shot signed out.",
		});
		await expect(
			postedRejection(
				tool.run({ operation: "remove", repo: "acme/app" }, t.context(alice)),
			),
		).resolves.toMatch(/ログイン情報がありません/);
	});

	it("set・remove 以外の operation は、ログイン情報を変えずに受け付ける operation を挙げて断る", async () => {
		const t = setup();
		const saved = {
			loginPath: "/login",
			fields: { "#p": PASSWORD },
			submit: "b",
			host: "pr-1.example.com",
		};
		await t.store.save("acme/app", saved, "alice-gh");
		const run = previewLoginTool(t.deps).run(
			{ ...INPUT, operation: "delete" as PreviewLoginOperation },
			t.context(alice, "en"),
		);
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(/Give operation as one of set, remove/);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(t.store.find("acme/app")).resolves.toEqual(saved);
		expect(
			t.sqlite.prepare("SELECT * FROM preview_login_drafts").all(),
		).toEqual([]);
	});
});

describe("カードのボタンとモーダル", () => {
	function connected(t: ReturnType<typeof setup>) {
		const log: unknown[] = [];
		const thread = { locale: () => "ja" } as unknown as ThreadHandle;
		const poster: ThreadPoster = {
			openDM: async (userId) => `slack:D${userId}:`,
			postMessage: async (_threadId, message) => {
				log.push(message);
				return { id: "SENT" };
			},
			editMessage: async () => undefined,
		};
		const modals: PreviewLoginModals = {
			open: (draftId, user, locale) =>
				openLogin(t.deps, { actor: user, draftId }, locale),
			submit: (draftId, user, values, locale) =>
				submitLogin(t.deps, { actor: user, draftId, values }, locale),
		};
		const ingress = new ChatIngress({
			threads: async () => thread,
			poster: () => poster,
			previewLogins: modals,
		});
		const press = (userId: string, draftId: string) => {
			const told: string[] = [];
			const opened: unknown[] = [];
			const run = ingress.action({
				actionId: PREVIEW_LOGIN_OPEN_ACTION,
				value: draftId,
				user: { userId },
				threadId: THREAD,
				messageId: "CARD",
				adapter: { name: "slack", editMessage: async () => undefined },
				thread: {
					post: async () => undefined,
					postEphemeral: async (_user: string, message: string) => {
						told.push(message);
						return {};
					},
				},
				openModal: async (modal: unknown) => {
					opened.push(modal);
				},
			} as unknown as Parameters<ChatIngress["action"]>[0]);
			return { run, told, opened };
		};
		return { ingress, log, press };
	}

	it("管理者が押すと入力欄ごとのモーダルが開き、送ると保存してスレッドには値なしで伝える", async () => {
		const t = setup();
		const draft = await t.prepare();
		const c = connected(t);
		const pressed = c.press(alice.userId, draft.id);
		await pressed.run;
		expect(pressed.told).toEqual([]);
		expect(pressed.opened).toMatchObject([
			{
				callbackId: "preview_login",
				children: [
					{ id: "field_0", label: "#email" },
					{ id: "field_1", label: "#password" },
				],
			},
		]);
		const { privateMetadata } = pressed.opened[0] as {
			privateMetadata: string;
		};
		await expect(
			c.ingress.submitPreviewLogin({
				privateMetadata,
				values: { field_0: "qa@example.com", field_1: PASSWORD },
				user: { userId: alice.userId },
			}),
		).resolves.toBeUndefined();
		expect(c.log).toEqual([
			{
				markdown:
					"acme/app のプレビューのログイン情報を保存しました。次のプレビューから、登録したホストならログインしてから撮ります",
			},
		]);
		await expect(t.store.find("acme/app")).resolves.toMatchObject({
			fields: { "#password": PASSWORD },
		});
	});

	it("管理者でない人が押すとモーダルを開かず、本人にだけ理由を伝える。送っても保存せずモーダルに理由を出す", async () => {
		const t = setup();
		const draft = await t.prepare();
		const c = connected(t);
		const pressed = c.press(bob.userId, draft.id);
		await pressed.run;
		expect(pressed.opened).toEqual([]);
		expect(pressed.told).toEqual([expect.stringMatching(/管理者/)]);
		const response = await c.ingress.submitPreviewLogin({
			privateMetadata: JSON.stringify({ threadId: THREAD, draftId: draft.id }),
			values: { field_0: "a", field_1: "b" },
			user: { userId: bob.userId },
		});
		expect(response).toEqual({
			action: "errors",
			errors: { field_0: expect.stringMatching(/管理者/) },
		});
		expect(c.log).toEqual([]);
		await expect(t.store.find("acme/app")).resolves.toBeNull();
	});
});
