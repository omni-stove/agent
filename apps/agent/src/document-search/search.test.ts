import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { ReferenceReadError } from "../references/types";
import type { ChatUser } from "../types";
import { type FakeDriveFile, fakeDrive } from "./drive.test-helper";
import { parseFolderLink } from "./folder-link";
import { excerptsOf, searchDocuments } from "./search";
import { D1DocumentFolderStore } from "./store";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

const FOLDER = "application/vnd.google-apps.folder";
const DOC = "application/vnd.google-apps.document";
const SHEET = "application/vnd.google-apps.spreadsheet";

const FINANCE = "folderFinance0001";
const QUOTES = "folderQuotes00001";
const OTHER = "folderOther000001";
const SHARED_DRIVE = "0ASharedDrive0001";
const OTHER_DRIVE = "0AOtherDrive00001";

/**
 * Alice's Drive: 経理 (registered) holds 見積 and a spreadsheet, 見積 holds a document and a PDF, and 人事 (not
 * registered) holds a document that has the same words. The shared drive 法務 holds a folder with a document, and
 * another shared drive a document too. Bob can see none of 経理.
 */
const FILES: Record<string, FakeDriveFile> = {
	[FINANCE]: {
		name: "経理",
		mimeType: FOLDER,
		parents: ["rootAlice"],
		hiddenFrom: ["tok-bob"],
	},
	[QUOTES]: {
		name: "見積",
		mimeType: FOLDER,
		parents: [FINANCE],
		hiddenFrom: ["tok-bob"],
	},
	[OTHER]: { name: "人事", mimeType: FOLDER, parents: ["rootAlice"] },
	docNested: {
		name: "部品 A の見積",
		mimeType: DOC,
		parents: [QUOTES],
		markdown: "# 見積\n\n部品 A を 100 個発注する。\n単価は 1,200 円。",
		modifiedTime: "2026-12-20T09:00:00.000Z",
		hiddenFrom: ["tok-bob"],
	},
	sheetDirect: {
		name: "発注一覧",
		mimeType: SHEET,
		parents: [FINANCE],
		sheets: [
			{
				title: "一覧",
				values: [
					["品名", "発注数"],
					["部品 B", 3],
				],
			},
		],
		hiddenFrom: ["tok-bob"],
	},
	pdfNested: {
		name: "発注書.pdf",
		mimeType: "application/pdf",
		parents: [QUOTES],
		hiddenFrom: ["tok-bob"],
	},
	docOutside: {
		name: "人事の発注メモ",
		mimeType: DOC,
		parents: [OTHER],
		markdown: "発注の権限は部長にある",
	},
	[SHARED_DRIVE]: { name: "法務", mimeType: FOLDER, driveId: SHARED_DRIVE },
	sharedSub: {
		name: "契約",
		mimeType: FOLDER,
		parents: [SHARED_DRIVE],
		driveId: SHARED_DRIVE,
	},
	docShared: {
		name: "発注規程",
		mimeType: DOC,
		parents: ["sharedSub"],
		driveId: SHARED_DRIVE,
		markdown: "100 万円を超える発注は部長の承認が要る",
	},
	docOtherDrive: {
		name: "別の発注規程",
		mimeType: DOC,
		parents: [OTHER_DRIVE],
		driveId: OTHER_DRIVE,
		markdown: "発注はすべて社長の承認が要る",
	},
};

async function setup(
	options: {
		folders?: { folderId: string; name: string; driveId: string | null }[];
		searchResults?: string[];
		listStatus?: number;
	} = {},
) {
	const { db } = fakeD1();
	const store = new D1DocumentFolderStore(db, "slack", () => 1000);
	const folders = options.folders ?? [
		{ folderId: FINANCE, name: "経理", driveId: null },
	];
	for (const folder of folders) {
		await store.add(folder, alice, 20);
	}
	const drive = fakeDrive({
		files: FILES,
		searchResults: options.searchResults ?? [
			"docOutside",
			"docNested",
			"sheetDirect",
			"pdfNested",
		],
		tokens: { U0ALICE: "tok-alice", U0BOB: "tok-bob" },
		listStatus: options.listStatus,
	});
	return {
		drive,
		search: (user: ChatUser, query = "発注") =>
			searchDocuments(
				{ folders: store, tokens: drive.tokens, fetch: drive.fetch },
				{ query, user, locale: "ja" },
			),
	};
}

describe("searchDocuments", () => {
	it("登録したフォルダの下の階層にある文書を、タイトル・リンク・更新日・抜粋つきで返す", async () => {
		const t = await setup();
		const result = await t.search(alice);
		expect(result.kind).toBe("found");
		if (result.kind !== "found") {
			return;
		}
		expect(result.documents.map((each) => each.title)).toEqual([
			"部品 A の見積",
			"発注一覧",
			"発注書.pdf",
		]);
		expect(result.documents[0]).toEqual({
			title: "部品 A の見積",
			url: "https://docs.google.com/document/d/docNested/edit",
			modifiedTime: "2026-12-20T09:00:00.000Z",
			folder: { folderId: FINANCE, name: "経理" },
			excerpts: ["# 見積 部品 A を 100 個発注する。 単価は 1,200 円。"],
			unreadable: null,
		});
		expect(result.documents[1]?.excerpts).toEqual([
			"一覧: 品名 | 発注数 一覧: 部品 B | 3",
		]);
		expect(result.hidden).toEqual([]);
	});

	it("Drive が返しても、登録したフォルダの外の文書は結果に出さず、中身も読まない", async () => {
		const t = await setup();
		const result = await t.search(alice);
		if (result.kind !== "found") {
			throw new Error(result.kind);
		}
		expect(result.documents.map((each) => each.url)).not.toContain(
			"https://docs.google.com/document/d/docOutside/edit",
		);
		expect(
			t.drive.calls.some((url) => url.pathname.includes("docOutside/export")),
		).toBe(false);
	});

	it("Google ドキュメントとスプレッドシートのほかは、読めなかったものとして理由を添えて返す", async () => {
		const result = await (await setup()).search(alice);
		if (result.kind !== "found") {
			throw new Error(result.kind);
		}
		expect(result.documents[2]).toMatchObject({
			title: "発注書.pdf",
			url: "https://drive.google.com/file/d/pdfNested/view",
			excerpts: [],
			unreadable:
				"この種類のファイル（application/pdf）は中身を読みません。読むのは Google ドキュメントとスプレッドシートだけです",
		});
	});

	it("共有ドライブを登録すれば、その共有ドライブだけを探し、ほかの共有ドライブの文書は出さない", async () => {
		const t = await setup({
			folders: [
				{ folderId: SHARED_DRIVE, name: "法務", driveId: SHARED_DRIVE },
			],
			searchResults: ["docOtherDrive", "docShared"],
		});
		const result = await t.search(alice);
		if (result.kind !== "found") {
			throw new Error(result.kind);
		}
		expect(result.documents.map((each) => each.title)).toEqual(["発注規程"]);
		expect(result.documents[0]?.excerpts).toEqual([
			"100 万円を超える発注は部長の承認が要る",
		]);
		const lists = t.drive.calls.filter(
			(url) => url.pathname === "/drive/v3/files",
		);
		expect(lists.map((url) => url.searchParams.get("driveId"))).toEqual([
			SHARED_DRIVE,
		]);
		expect(lists[0]?.searchParams.get("q")).toBe(
			"fullText contains '発注' and trashed = false and mimeType != 'application/vnd.google-apps.folder' and mimeType != 'application/vnd.google-apps.shortcut'",
		);
	});

	it("語句ごとに全部を含む文書を探し、引用符を Drive の書き方で逃がす", async () => {
		const t = await setup({ searchResults: [] });
		await t.search(alice, "部品  O'Neil");
		const list = t.drive.calls.find(
			(url) => url.pathname === "/drive/v3/files",
		);
		expect(list?.searchParams.get("q")).toMatch(
			/^fullText contains '部品' and fullText contains 'O\\'Neil' and /,
		);
	});

	it("未登録・未連携・権限なし・0 件を区別して返す", async () => {
		expect(await (await setup({ folders: [] })).search(alice)).toEqual({
			kind: "no_folders",
		});
		expect(await (await setup()).search(carol)).toEqual({
			kind: "not_linked",
		});
		const noAccess = await (await setup()).search(bob);
		expect(noAccess.kind).toBe("no_access");
		if (noAccess.kind === "no_access") {
			expect(noAccess.hidden.map((folder) => folder.name)).toEqual(["経理"]);
		}
		expect(await (await setup({ searchResults: [] })).search(alice)).toEqual({
			kind: "none",
			hidden: [],
		});
	});

	it("見られないフォルダは探さずに伝え、見られるフォルダだけを探す", async () => {
		const t = await setup({
			folders: [
				{ folderId: FINANCE, name: "経理", driveId: null },
				{ folderId: SHARED_DRIVE, name: "法務", driveId: SHARED_DRIVE },
			],
			searchResults: ["docShared"],
		});
		const result = await t.search(bob);
		expect(result.kind).toBe("found");
		if (result.kind !== "found") {
			return;
		}
		expect(result.documents.map((each) => each.title)).toEqual(["発注規程"]);
		expect(result.hidden.map((folder) => folder.name)).toEqual(["経理"]);
		expect(
			t.drive.calls.some(
				(url) =>
					url.pathname === "/drive/v3/files" &&
					url.searchParams.get("corpora") === "user",
			),
		).toBe(false);
	});

	it("Drive が失敗すれば、理由を添えて投げる", async () => {
		const t = await setup({ listStatus: 500 });
		await expect(t.search(alice)).rejects.toThrow(ReferenceReadError);
	});

	it("語句が空なら探さない", async () => {
		const t = await setup();
		await expect(t.search(alice, "  ")).rejects.toThrow(RangeError);
	});
});

describe("excerptsOf", () => {
	it("語句の前後を切り出し、重なるものはつなぎ、切った側に … を付ける", () => {
		const text = `${"あ".repeat(200)}発注${"い".repeat(10)}承認${"う".repeat(200)}`;
		expect(excerptsOf(text, ["発注", "承認"])).toEqual([
			`…${"あ".repeat(80)}発注${"い".repeat(10)}承認${"う".repeat(80)}…`,
		]);
	});

	it("大文字と小文字を区別せずに見つける", () => {
		expect(excerptsOf("Purchase Order", ["order"])).toEqual(["Purchase Order"]);
	});
});

describe("parseFolderLink", () => {
	it.each([
		["https://drive.google.com/drive/folders/folderFinance0001", FINANCE],
		[
			"https://drive.google.com/drive/u/1/folders/folderFinance0001?usp=sharing",
			FINANCE,
		],
		[
			"https://drive.google.com/drive/mobile/folders/folderFinance0001",
			FINANCE,
		],
		["https://drive.google.com/open?id=folderFinance0001", FINANCE],
		["folderFinance0001", FINANCE],
	])("%s からフォルダの ID を取り出す", (link, id) => {
		expect(parseFolderLink(link)).toBe(id);
	});

	it.each([
		"https://docs.google.com/document/d/docNested/edit",
		"https://drive.google.com/file/d/pdfNested/view",
		"http://drive.google.com/drive/folders/folderFinance0001",
		"経理",
		"Finance",
	])("%s はフォルダのリンクとして読まない", (link) => {
		expect(parseFolderLink(link)).toBeNull();
	});
});
