import { describe, expect, it } from "vitest";
import { ToolError } from "../conversation/errors";
import {
	type ApiTokenInput,
	apiTokenTool,
	MAX_TOKEN_NAME_LENGTH,
} from "../conversation/tools/api-token";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser, ToolContext } from "../types";
import type { AdminCheck } from "../users/admins";
import { D1ApiTokenStore, newApiTokenSecret, sha256Hex } from "./store";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const SECRET = `agt_${"T0k3n".repeat(8)}abc`;

function setup(options: { isPublic?: boolean } = {}) {
	const { db, sqlite } = fakeD1();
	const tokens = new D1ApiTokenStore({
		db,
		now: () => Date.UTC(2026, 11, 16, 3),
		newSecret: () => SECRET,
	});
	const admins: AdminCheck = async (user) => user.userId === alice.userId;
	const tool = apiTokenTool({
		tokens,
		admins,
		channel: { platform: "slack", channelId: "C0DEV" },
		isPublic: async () => options.isPublic ?? true,
		origin: "https://agent.example.com",
	});
	return {
		sqlite,
		tokens,
		run: (input: ApiTokenInput, user: ChatUser = alice) =>
			tool.run(input, {
				user,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as ToolContext),
	};
}

describe("api_token", () => {
	it("issue はトークンを本人にだけ見せ、スレッドとモデルへの結果と D1 には出さない", async () => {
		const t = setup();
		const output = await t.run({ operation: "issue", name: "監視 bot" });
		expect(output.ephemeral).toContain(SECRET);
		expect(output.ephemeral).toContain(
			"POST https://agent.example.com/api/turns",
		);
		const { ephemeral: _shownToTheUserAlone, ...forModel } = output;
		expect(JSON.stringify(forModel)).not.toContain(SECRET);
		expect(output.reply).toBe(
			"API トークン「監視 bot」を発行しました。<#C0DEV> でだけ使え、頼まれたことは <@U0ALICE> さんの名前で調べます。トークンは発行した人にだけ表示しました",
		);
		const rows = t.sqlite.prepare("SELECT * FROM api_tokens").all();
		expect(JSON.stringify(rows)).not.toContain(SECRET);
		expect(rows).toEqual([
			expect.objectContaining({
				name: "監視 bot",
				token_sha256: await sha256Hex(SECRET),
				platform: "slack",
				issued_by: "U0ALICE",
				channel_id: "C0DEV",
				locale: "ja",
				last_used_at: null,
				revoked_at: null,
			}),
		]);
		expect(await t.tokens.authenticate(SECRET)).toMatchObject({
			name: "監視 bot",
			issuedBy: alice,
			channel: { platform: "slack", channelId: "C0DEV" },
		});
	});

	it.each<ApiTokenInput>([
		{ operation: "issue", name: "監視 bot" },
		{ operation: "list" },
		{ operation: "revoke", name: "監視 bot" },
	])("管理者でなければ $operation を断る", async (input) => {
		const t = setup();
		const refused = await t.run(input, bob).catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ToolError);
		expect(refused).toMatchObject({
			message: "API トークンを扱えるのは agent の管理者だけです",
			final: true,
		});
		expect(t.sqlite.prepare("SELECT * FROM api_tokens").all()).toEqual([]);
	});

	it("公開チャンネルでなければ発行しない", async () => {
		const t = setup({ isPublic: false });
		await expect(
			t.run({ operation: "issue", name: "監視 bot" }),
		).rejects.toThrow("公開チャンネルでだけ");
		expect(t.sqlite.prepare("SELECT * FROM api_tokens").all()).toEqual([]);
	});

	it("使われている名前では発行せず、取り消せば同じ名前で発行し直せる", async () => {
		const { db } = fakeD1();
		const tokens = new D1ApiTokenStore({ db });
		const issue = () =>
			tokens.issue({
				name: "監視 bot",
				issuedBy: alice,
				channel: { platform: "slack", channelId: "C0DEV" },
				locale: "ja",
			});
		const first = await issue();
		expect(first).not.toBeNull();
		expect(await issue()).toBeNull();
		expect(
			await tokens.issue({
				name: " 監視  BOT ",
				issuedBy: alice,
				channel: { platform: "slack", channelId: "C0OTHER" },
				locale: "ja",
			}),
		).toBeNull();
		expect(await tokens.revoke("slack", "監視 BOT")).toMatchObject({
			name: "監視 bot",
		});
		const second = await issue();
		expect(second?.secret).not.toBe(first?.secret);
		expect(
			(await tokens.authenticate(first?.secret ?? ""))?.revokedAt,
		).not.toBeNull();
		expect((await tokens.authenticate(second?.secret ?? ""))?.revokedAt).toBe(
			null,
		);
	});

	it("list は使えるトークンを、最後に使った日とともに返す", async () => {
		const t = setup();
		expect((await t.run({ operation: "list" })).reply).toBe(
			"使える API トークンはありません",
		);
		const issued = await t.run({ operation: "issue", name: "監視 bot" });
		await t.tokens.touch(
			(await t.tokens.authenticate(SECRET))?.id ?? Number.NaN,
		);
		const listed = await t.run({ operation: "list" });
		expect(listed.reply).toBe(
			"使える API トークンは 1 件です\n- **監視 bot**: <#C0DEV>・発行 <@U0ALICE>（2026-12-16）・最後に使われたのは 2026-12-16",
		);
		expect(listed.tokens).toEqual([
			{ ...issued.tokens[0], last_used_at: Date.UTC(2026, 11, 16, 3) },
		]);
		expect(JSON.stringify(listed)).not.toContain(SECRET);
	});

	it("revoke で取り消したトークンは list に出ず、知らない名前ならあるものを伝える", async () => {
		const t = setup();
		await t.run({ operation: "issue", name: "監視 bot" });
		await expect(
			t.run({ operation: "revoke", name: "別の bot" }),
		).rejects.toThrow("あるのは 「監視 bot」 です");
		expect((await t.run({ operation: "revoke", name: "監視 bot" })).reply).toBe(
			"API トークン「監視 bot」を取り消しました。このトークンでの依頼はもう受け付けません",
		);
		expect((await t.run({ operation: "list" })).tokens).toEqual([]);
		expect((await t.tokens.authenticate(SECRET))?.revokedAt).not.toBeNull();
	});

	it("名前が無いか長すぎれば、モデルが直せる形で断る", async () => {
		const t = setup();
		await expect(t.run({ operation: "issue" })).rejects.toMatchObject({
			message: "トークンの名前がありません",
			final: false,
		});
		await expect(
			t.run({
				operation: "issue",
				name: "x".repeat(MAX_TOKEN_NAME_LENGTH + 1),
			}),
		).rejects.toMatchObject({ final: false });
	});
});

describe("newApiTokenSecret", () => {
	it("接頭辞の後に 32 バイトを base64url で書き、毎回違うものを作る", () => {
		const a = newApiTokenSecret();
		expect(a).toMatch(/^agt_[A-Za-z0-9_-]{43}$/);
		expect(newApiTokenSecret()).not.toBe(a);
	});
});
