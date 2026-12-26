import { describe, expect, it } from "vitest";
import { fakeD1, registerUsersIn } from "../../d1.test-helper";
import { fakeDrive } from "../../document-search/drive.test-helper";
import { D1DocumentFolderStore } from "../../document-search/store";
import type { ChatUser, ToolContext } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { D1UserRegistry } from "../../users/registry";
import { ToolError } from "../errors";
import {
	type DocumentFolderInput,
	documentFolderTool,
	MAX_DOCUMENT_FOLDERS,
} from "./document-folder";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

const FOLDER = "application/vnd.google-apps.folder";
const FINANCE = "folderFinance0001";
const SHARED_DRIVE = "0ASharedDrive0001";
const FINANCE_URL = `https://drive.google.com/drive/folders/${FINANCE}`;

/**
 * Alice and Carol are admins and Bob is not; all three are registered. Alice has linked Google and sees 経理, the
 * shared drive 法務 and a document; Carol has not linked Google. Hidden is a folder Alice cannot see.
 */
function setup() {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: alice.userId, githubLogin: "alice-gh" },
		{ platform: "slack", userId: bob.userId, githubLogin: "bob-gh" },
		{ platform: "slack", userId: carol.userId, githubLogin: "carol-gh" },
	]);
	const admins: AdminCheck = async (user) => user.userId !== bob.userId;
	const store = new D1DocumentFolderStore(db, "slack", () => 1000);
	const drive = fakeDrive({
		files: {
			[FINANCE]: { name: "経理", mimeType: FOLDER, parents: ["root"] },
			[SHARED_DRIVE]: {
				name: "法務",
				mimeType: FOLDER,
				driveId: SHARED_DRIVE,
			},
			docNested: {
				name: "見積",
				mimeType: "application/vnd.google-apps.document",
				parents: [FINANCE],
			},
			folderHidden00001: {
				name: "役員",
				mimeType: FOLDER,
				hiddenFrom: ["tok-alice"],
			},
			folderTrashed0001: { name: "古い", mimeType: FOLDER, trashed: true },
		},
		tokens: { U0ALICE: "tok-alice" },
	});
	const tool = documentFolderTool({
		folders: store,
		users: new D1UserRegistry({ db }),
		admins,
		tokens: drive.tokens,
		fetch: drive.fetch,
	});
	return {
		store,
		drive,
		run: (input: DocumentFolderInput, user: ChatUser = alice) =>
			tool.run(input, {
				threadId: "slack:C0DEV:1.0",
				user,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as unknown as ToolContext),
	};
}

async function refusal(promise: Promise<unknown>): Promise<ToolError> {
	const error = await promise.then(
		() => null,
		(thrown: unknown) => thrown,
	);
	if (!(error instanceof ToolError)) {
		throw new Error(`expected a ToolError: ${String(error)}`);
	}
	return error;
}

describe("document_folder", () => {
	it("add で管理者がフォルダを登録し、抜粋が公開チャンネルに出ることを返事で伝える", async () => {
		const t = setup();
		const added = await t.run({ operation: "add", folder: FINANCE_URL });
		expect(added.reply).toBe(
			[
				`文書を探すフォルダに「経理」を登録しました: ${FINANCE_URL}`,
				"このフォルダとその下のフォルダにある文書は、探した人が見られれば、タイトル・リンク・中身の抜粋が探した公開チャンネルに出ます。チャンネルの誰にでも見えてよい文書だけを置いてください",
			].join("\n"),
		);
		expect(await t.store.list()).toEqual([
			{
				folderId: FINANCE,
				name: "経理",
				driveId: null,
				addedBy: alice.userId,
				createdAt: 1000,
			},
		]);
	});

	it("共有ドライブも登録でき、list で共有ドライブと分かる", async () => {
		const t = setup();
		await t.run({
			operation: "add",
			folder: `https://drive.google.com/drive/u/0/folders/${SHARED_DRIVE}?usp=sharing`,
		});
		await t.run({ operation: "add", folder: FINANCE_URL });
		const listed = await t.run({ operation: "list" }, bob);
		expect(listed.reply).toBe(
			[
				"文書を探すフォルダは 2 件です",
				`- 法務（共有ドライブ）: https://drive.google.com/drive/folders/${SHARED_DRIVE}`,
				`- 経理: ${FINANCE_URL}`,
			].join("\n"),
		);
		expect((await t.store.list())[0]?.driveId).toBe(SHARED_DRIVE);
	});

	it("管理者でない人は登録も削除もできない", async () => {
		const t = setup();
		const add = await refusal(
			t.run({ operation: "add", folder: FINANCE_URL }, bob),
		);
		expect(add.final).toBe(true);
		expect(await t.store.list()).toEqual([]);
		expect(t.drive.calls).toEqual([]);

		await t.run({ operation: "add", folder: FINANCE_URL });
		const remove = await refusal(
			t.run({ operation: "remove", folder: FINANCE_URL }, bob),
		);
		expect(remove.final).toBe(true);
		expect((await t.store.list()).map((folder) => folder.folderId)).toEqual([
			FINANCE,
		]);
	});

	it("remove で管理者が登録を外し、登録されていないものは外せないと答える", async () => {
		const t = setup();
		await t.run({ operation: "add", folder: FINANCE_URL });
		const removed = await t.run(
			{ operation: "remove", folder: FINANCE_URL },
			carol,
		);
		expect(removed.reply).toBe(
			`文書を探すフォルダから「経理」を外しました: ${FINANCE_URL}`,
		);
		expect(await t.store.list()).toEqual([]);
		const again = await refusal(
			t.run({ operation: "remove", folder: FINANCE_URL }),
		);
		expect(again.message).toBe(
			`${FINANCE_URL} は文書を探すフォルダに登録されていません`,
		);
		expect((await t.run({ operation: "list" })).reply).toBe(
			"文書を探すフォルダはまだ登録されていません。管理者が「この共有フォルダを文書の検索先に登録して」とリンクを添えて頼むと登録できます",
		);
	});

	it("登録する人が Google と連携していなければ、フォルダを確かめられないので登録しない", async () => {
		const t = setup();
		const error = await refusal(
			t.run({ operation: "add", folder: FINANCE_URL }, carol),
		);
		expect(error.message).toBe(
			"フォルダを確かめるには、登録する人が Google と連携している必要があります。先に「Google と連携して」と頼んでください",
		);
		expect(await t.store.list()).toEqual([]);
	});

	it.each([
		["folderHidden00001", "登録しようとした人がそのフォルダを見られないか"],
		["folderTrashed0001", "登録しようとした人がそのフォルダを見られないか"],
		["folderMissing0001", "登録しようとした人がそのフォルダを見られないか"],
		["docNested", "そのリンクはフォルダではなくファイルを指しています"],
	])("%s は登録しない", async (id, reason) => {
		const t = setup();
		const error = await refusal(
			t.run({
				operation: "add",
				folder: `https://drive.google.com/drive/folders/${id}`,
			}),
		);
		expect(error.message).toContain(reason);
		expect(error.final).toBe(true);
		expect(await t.store.list()).toEqual([]);
	});

	it("フォルダのリンクでないものや無いものは、モデルに直させる", async () => {
		const t = setup();
		const file = await refusal(
			t.run({
				operation: "add",
				folder: "https://docs.google.com/document/d/docNested/edit",
			}),
		);
		expect(file.final).toBe(false);
		expect(file.message).toContain("フォルダのリンクとして読めません");
		const missing = await refusal(t.run({ operation: "remove" }));
		expect(missing.final).toBe(false);
		const unknown = await refusal(
			t.run({ operation: "search" } as unknown as DocumentFolderInput),
		);
		expect(unknown.message).toBe(
			'operation は add・list・remove のどれかで指定してください: "search"',
		);
	});

	it("同じフォルダは二度登録せず、上限を超えても登録しない", async () => {
		const t = setup();
		await t.run({ operation: "add", folder: FINANCE_URL });
		const twice = await refusal(
			t.run({ operation: "add", folder: FINANCE_URL }),
		);
		expect(twice.message).toBe(
			"「経理」はもう文書を探すフォルダに登録されています",
		);
		for (let index = 1; index < MAX_DOCUMENT_FOLDERS; index++) {
			await t.store.add(
				{ folderId: `folderFiller${index}`, name: `${index}`, driveId: null },
				alice,
				MAX_DOCUMENT_FOLDERS,
			);
		}
		const full = await refusal(
			t.run({
				operation: "add",
				folder: `https://drive.google.com/drive/folders/${SHARED_DRIVE}`,
			}),
		);
		expect(full.message).toBe(
			`文書を探すフォルダは ${MAX_DOCUMENT_FOLDERS} 件まで登録できます。要らなくなったものを外してから、もう一度頼んでください`,
		);
	});
});
