import { describe, expect, it } from "vitest";
import { readZipEntry } from "./zip";
import { zipOf } from "./zip.test-helper";

const text = (bytes: Uint8Array | null) =>
	bytes === null ? null : new TextDecoder().decode(bytes);

describe("readZipEntry", () => {
	it("deflate されたエントリを名前で取り出す", async () => {
		const zip = zipOf({ "a.txt": "a", "usage.json": '{"model":"x"}' });
		expect(text(await readZipEntry(zip, "usage.json"))).toBe('{"model":"x"}');
	});

	it("無圧縮のエントリも取り出す", async () => {
		const zip = zipOf({ "usage.json": "stored" }, { stored: true });
		expect(text(await readZipEntry(zip, "usage.json"))).toBe("stored");
	});

	it("その名前のエントリが無ければ null", async () => {
		expect(await readZipEntry(zipOf({ "a.txt": "a" }), "usage.json")).toBe(
			null,
		);
	});

	it("ZIP でなければ投げる", async () => {
		await expect(
			readZipEntry(new TextEncoder().encode("not a zip at all, really"), "x"),
		).rejects.toThrow("not a ZIP archive");
	});
});
