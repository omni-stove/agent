import { afterEach, describe, expect, it, vi } from "vitest";
import { ModalDiscordAdapter } from "./discord-modal";
import { MAX_CONTENT } from "./discord-post";

const THREAD = "discord:12:13:14";

/** Stubs `fetch` with Discord answering each message with the next ID; returns the requests made. */
function stubDiscord() {
	const requests: { url: string; init: RequestInit }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit) => {
			requests.push({ url, init });
			return Response.json({ id: String(100 + requests.length) });
		}),
	);
	return requests;
}

function adapter() {
	return new ModalDiscordAdapter(
		{ botToken: "bot", publicKey: "00".repeat(32), applicationId: "11" },
		{ actions: [], files: [] },
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("ModalDiscordAdapter.postMessage", () => {
	it("2000 文字を超える返事は、欠けずに複数の投稿に分けてスレッドに順に出す", async () => {
		const requests = stubDiscord();
		const paragraph = (index: number) => `${index}${"あ".repeat(700)}`;
		const paragraphs = Array.from({ length: 6 }, (_, i) => paragraph(i));
		const sent = await adapter().postMessage(THREAD, {
			markdown: paragraphs.join("\n\n"),
		});
		expect(requests.length).toBeGreaterThan(1);
		const contents = requests.map(({ url, init }) => {
			expect(url).toBe("https://discord.com/api/v10/channels/14/messages");
			expect(init.headers).toMatchObject({ Authorization: "Bot bot" });
			return (JSON.parse(String(init.body)) as { content: string }).content;
		});
		for (const content of contents) {
			expect(content.length).toBeLessThanOrEqual(MAX_CONTENT);
			expect(content.endsWith("...")).toBe(false);
		}
		expect(contents.join("\n\n")).toBe(paragraphs.join("\n\n"));
		expect(sent.id).toBe("101");
	});

	it("全員宛てのメンションを含む本文は、利用者へのメンションだけを許して出す", async () => {
		const requests = stubDiscord();
		await adapter().postMessage(THREAD, {
			markdown: "@everyone テスト <@&99> <@15>",
		});
		expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
			content: "@everyone テスト <@&99> <@15>",
			allowed_mentions: { parse: ["users"] },
		});
	});

	it("ファイルは最初の投稿に、メンションの制限とともに付ける", async () => {
		const requests = stubDiscord();
		const sent = await adapter().postMessage(THREAD, {
			markdown: "@here 画像です",
			files: [
				{
					data: new Uint8Array([1, 2, 3]).buffer,
					filename: "a.png",
					mimeType: "image/png",
				},
			],
		});
		const form = requests[0]?.init.body as FormData;
		expect(JSON.parse(String(form.get("payload_json")))).toEqual({
			content: "@here 画像です",
			allowed_mentions: { parse: ["users"] },
			attachments: [{ id: 0, filename: "a.png" }],
		});
		expect((form.get("files[0]") as File).name).toBe("a.png");
		expect(sent.id).toBe("101");
	});

	it("Discord が断った投稿は、失敗として投げる", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("rate limited", { status: 429 })),
		);
		await expect(
			adapter().postMessage(THREAD, { markdown: "こんにちは" }),
		).rejects.toThrow(/429/);
	});
});
