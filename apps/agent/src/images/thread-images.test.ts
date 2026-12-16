import { expect, it, vi } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import { DiscordFileDownloader, SlackFileDownloader } from "../chat/files";
import { discordPlatform } from "../chat/platforms/discord";
import { slackPlatform } from "../chat/platforms/slack";
import { fakeD1 } from "../d1.test-helper";
import {
	alice,
	THREAD_ID,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { Env } from "../types";
import type { ImageRequest } from "./generators";
import { ImageRequestStore } from "./store";
import { ThreadImageStore } from "./thread-images";

const options = { maxBytes: 100, accept: () => true };

it("画像だけを重複なく覚え、新しいものから古い順に並べて返す", () => {
	const store = new ThreadImageStore(threadDatabase());
	const file = (name: string, mimeType = "image/png") => ({
		name,
		mimeType,
		size: null,
		url: `https://files.slack.com/${name}`,
	});
	store.add([file("a"), file("b", "application/pdf"), file("a"), file("c")]);
	store.add([{ ...file("d"), url: "", fileId: "F1" }], {
		use: "item",
		caption: "剣",
	});
	expect(store.recent(2).map(({ file: { name } }) => name)).toEqual(["c", "d"]);
	expect(store.recent(9)).toHaveLength(3);
	expect(store.recent(1)[0]).toMatchObject({
		use: "item",
		caption: "剣",
		file: { fileId: "F1" },
	});
});

it("フォームで内容を決めたあとも、スレッドの画像を取得してモデルに渡す", async () => {
	const run = threadDatabase();
	const requests: ImageRequest[] = [];
	const session = new ThreadSession({
		env: { DB: fakeD1().db } as unknown as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		threadFiles: {
			download: async (file) => ({
				bytes: new TextEncoder().encode(file.fileId),
				name: file.name,
				mimeType: "image/png",
			}),
		},
		imageGenerators: {
			character: {
				references: { max: 1 },
				generate: async (request) => {
					requests.push(request);
					return { data: new Uint8Array([1]), mimeType: "image/png" };
				},
			},
		},
	});
	session.rememberImages(
		[{ name: "k", mimeType: "image/png", size: 1, url: "", fileId: "F1" }],
		{ use: "character", caption: "knight" },
	);
	new ImageRequestStore(run, Date.now, () => "ja").create({
		use: "character",
		description: "a knight",
		aspect: null,
		references: [{ image: 1, role: "subject" }],
		requestedBy: alice,
	});
	await session.completeImageRequest(1, {}, alice);
	expect((await session.drawImageRequest(1)).request?.status).toBe("drawn");
	expect(requests[0].references).toEqual([
		{ data: new TextEncoder().encode("F1"), mimeType: "image/png" },
	]);
});

it("投稿の応答から、上げたファイルの場所を読む", () => {
	expect(
		slackPlatform.uploadedFiles({ id: "1", raw: { uploadedFileIds: ["F1"] } }),
	).toEqual([{ url: "", fileId: "F1" }]);
	expect(
		discordPlatform.uploadedFiles({
			id: "9",
			raw: { attachments: [{ url: "https://cdn.discordapp.com/a" }] },
		}),
	).toEqual([{ url: "https://cdn.discordapp.com/a", messageId: "9" }]);
	expect(slackPlatform.uploadedFiles({ id: "1" })).toEqual([]);
});

it("Slack の ID だけのファイルは、files.info の URL から取得する", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ file: { url_private: "https://files.slack.com/x" } }),
		)
		.mockResolvedValueOnce(new Response("art"));
	const { bytes } = await new SlackFileDownloader({
		token: "t",
		fetch,
		locale: () => "ja",
	}).download(
		{ name: "x", mimeType: "image/png", size: 1, url: "", fileId: "F1" },
		options,
	);
	expect(new TextDecoder().decode(bytes)).toBe("art");
	expect(fetch.mock.calls[0][0]).toBe(
		"https://slack.com/api/files.info?file=F1",
	);
});

it("Discord の期限切れの URL は、投稿を読み直して取得する", async () => {
	const base = "https://cdn.discordapp.com/attachments/10/20/x.png";
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response(null, { status: 404 }))
		.mockResolvedValueOnce(
			Response.json({ attachments: [{ id: "20", url: `${base}?ex=2` }] }),
		)
		.mockResolvedValueOnce(new Response("art"));
	const { bytes } = await new DiscordFileDownloader({
		token: "t",
		fetch,
		locale: () => "ja",
	}).download(
		{ name: "x", mimeType: "image/png", size: 1, url: base, messageId: "30" },
		options,
	);
	expect(new TextDecoder().decode(bytes)).toBe("art");
	expect(fetch.mock.calls[1][0]).toBe(
		"https://discord.com/api/v10/channels/10/messages/30",
	);
	expect(fetch.mock.calls[2][0]).toBe(`${base}?ex=2`);
});
