import { describe, expect, it } from "vitest";
import { ThreadFileError } from "../chat/files";
import type { ThreadFile } from "../types";
import { attachmentSnapshot, readAttachments } from "./attachments";
import { ToolError } from "./errors";
import type { ThreadFileDownloader } from "./tools/create-freee-expense";

const MB = 1024 * 1024;

function file(name: string, size: number | null = 10): ThreadFile {
	return {
		name,
		mimeType: null,
		size,
		url: `https://files.slack.com/files-pri/T1-F1/${name}`,
	};
}

/** A downloader that serves `contents` by file name, checking `accept` and `maxBytes` as Slack's does. */
function downloader(
	contents: Record<string, { mimeType: string; bytes: Uint8Array }>,
) {
	const asked: { name: string; maxBytes: number }[] = [];
	const files: ThreadFileDownloader = {
		async download(target, options) {
			asked.push({ name: target.name, maxBytes: options.maxBytes });
			const content = contents[target.name];
			if (content === undefined) {
				throw new ThreadFileError(
					"forbidden",
					`「${target.name}」を Slack から読めませんでした`,
				);
			}
			if (!options.accept(content.mimeType)) {
				throw new ThreadFileError("unsupported_type", "unsupported");
			}
			if (content.bytes.byteLength > options.maxBytes) {
				throw new ThreadFileError(
					"too_large",
					`「${target.name}」は大きすぎます`,
				);
			}
			return { ...content, name: target.name };
		},
	};
	return { files, asked };
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe("readAttachments", () => {
	it("画像・PDF・テキストを番号のラベルの後に content block にし、読めないものは理由を返す", async () => {
		const { files } = downloader({
			"shot.png": { mimeType: "image/png", bytes: bytes("png") },
			"spec.pdf": { mimeType: "application/pdf", bytes: bytes("pdf") },
			"log.txt": { mimeType: "text/plain", bytes: bytes("エラーです") },
			"book.xlsx": {
				mimeType:
					"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				bytes: bytes("xlsx"),
			},
		});
		const read = await readAttachments(files, [
			file("shot.png"),
			file("spec.pdf"),
			file("log.txt"),
			file("book.xlsx"),
			file("secret.png"),
		]);

		expect(read.unread).toEqual([
			null,
			null,
			null,
			"画像・PDF・テキスト以外のファイルは読めません",
			"「secret.png」を Slack から読めませんでした",
		]);
		expect(read.blocks).toEqual([
			{ type: "text", text: "File 1: shot.png" },
			{
				type: "image",
				source: {
					type: "base64",
					media_type: "image/png",
					data: Buffer.from("png").toString("base64"),
				},
			},
			{ type: "text", text: "File 2: spec.pdf" },
			{
				type: "document",
				title: "spec.pdf",
				source: {
					type: "base64",
					media_type: "application/pdf",
					data: Buffer.from("pdf").toString("base64"),
				},
			},
			{ type: "text", text: "File 3: log.txt" },
			{
				type: "document",
				title: "log.txt",
				source: { type: "text", media_type: "text/plain", data: "エラーです" },
			},
		]);
	});

	it("API の上限を超える画像は読まず、ターン全体の大きさが上限を超えるファイルはダウンロードしない", async () => {
		const { files, asked } = downloader({
			"big.png": { mimeType: "image/png", bytes: new Uint8Array(4 * MB) },
			"a.pdf": { mimeType: "application/pdf", bytes: new Uint8Array(9 * MB) },
			"b.pdf": { mimeType: "application/pdf", bytes: new Uint8Array(9 * MB) },
		});
		const read = await readAttachments(files, [
			file("big.png", 4 * MB),
			file("a.pdf", 9 * MB),
			file("b.pdf", 9 * MB),
			file("c.pdf", 9 * MB),
		]);

		expect(read.unread).toEqual([
			"3 MB を超えるため読めません",
			null,
			null,
			"この投稿のファイルを合わせた大きさが上限を超えます",
		]);
		expect(asked.map((entry) => entry.name)).toEqual([
			"big.png",
			"a.pdf",
			"b.pdf",
		]);
		expect(asked[2]?.maxBytes).toBe(10 * MB);
	});

	it("11 件目からは読まない", async () => {
		const contents = Object.fromEntries(
			Array.from({ length: 11 }, (_, index) => [
				`${index}.txt`,
				{ mimeType: "text/plain", bytes: bytes("x") },
			]),
		);
		const read = await readAttachments(
			downloader(contents).files,
			Object.keys(contents).map((name) => file(name)),
		);

		expect(read.unread.slice(9)).toEqual([
			null,
			"1 回に読めるファイルは 10 件までです",
		]);
	});
});

describe("attachmentSnapshot", () => {
	it("番号のファイルを、url_private を URL にした原本のまま返す", async () => {
		const { files } = downloader({
			"spec.pdf": { mimeType: "application/pdf", bytes: bytes("pdf") },
		});
		const snapshot = await attachmentSnapshot(files, [file("spec.pdf")], 1);

		expect(snapshot).toEqual({
			title: "Slack に添付されたファイル: spec.pdf",
			url: "https://files.slack.com/files-pri/T1-F1/spec.pdf",
			contentType: "application/pdf",
			body: bytes("pdf"),
		});
	});

	it("無い番号やダウンロードの失敗は ToolError にする", async () => {
		const { files } = downloader({});

		await expect(attachmentSnapshot(files, [], 1)).rejects.toThrow(
			"この投稿にはファイルが付いていません",
		);
		await expect(attachmentSnapshot(files, [file("a.png")], 2)).rejects.toThrow(
			"2 番のファイルはありません。付いているのは 1 件です",
		);
		await expect(
			attachmentSnapshot(files, [file("a.png")], 1),
		).rejects.toBeInstanceOf(ToolError);
	});
});
