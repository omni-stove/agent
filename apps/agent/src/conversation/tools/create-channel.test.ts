import { describe, expect, it } from "vitest";
import type { ChannelCreation } from "../../channels/create";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { createChannelTool } from "./create-channel";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };

function contextIn(locale: "ja" | "en"): ToolContext {
	return {
		user: alice,
		files: [],
		locale,
		timeZone: "Asia/Tokyo",
	} as unknown as ToolContext;
}

function toolAnswering(creation: ChannelCreation) {
	const asked: { name: string; requester: ChatUser }[] = [];
	const tool = createChannelTool({
		async create(input) {
			asked.push(input);
			return creation;
		},
	});
	return { tool, asked };
}

const channel = {
	id: "C0NEW",
	name: "proj-x",
	url: "https://slack.com/archives/C0NEW",
};

async function refusal(promise: Promise<unknown>): Promise<ToolError> {
	const error = await promise.then(
		() => null,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(ToolError);
	return error as ToolError;
}

describe("create_channel", () => {
	it("受け取るのは name だけで、はっきり頼まれたときだけ呼ぶと説明に書く", () => {
		const { tool } = toolAnswering({ status: "unsupported" });
		expect(tool.name).toBe("create_channel");
		expect(tool.inputSchema.required).toEqual(["name"]);
		expect(Object.keys(tool.inputSchema.properties as object)).toEqual([
			"name",
		]);
		expect(tool.description).toContain("clearly asks");
		expect(tool.readOnly).toBeUndefined();
	});

	it("頼んだ人の名前のまま、先頭の # と前後の空白だけを除いて作り、招待したと伝える", async () => {
		const { tool, asked } = toolAnswering({
			status: "created",
			channel,
			invite: { status: "invited" },
		});

		const output = await tool.run({ name: " #proj-x " }, contextIn("ja"));

		expect(asked).toEqual([{ name: "proj-x", requester: alice }]);
		expect(output).toEqual({
			reply: `公開チャンネル #proj-x を作り、招待しました: ${channel.url}`,
			channel,
			created: true,
			invited: true,
		});
	});

	it("同じ名前があれば作らずにリンクを返し、アーカイブ済みならそう伝える", async () => {
		const open = await toolAnswering({
			status: "exists",
			channel,
			archived: false,
		}).tool.run({ name: "proj-x" }, contextIn("ja"));
		expect(open).toEqual({
			reply: `公開チャンネル #proj-x は既にあるので、作っていません: ${channel.url}`,
			channel,
			created: false,
			invited: null,
		});

		const archived = await toolAnswering({
			status: "exists",
			channel,
			archived: true,
		}).tool.run({ name: "proj-x" }, contextIn("en"));
		expect(archived.created).toBe(false);
		expect(archived.reply).toContain("archived");
		expect(archived.reply).toContain(channel.url);
	});

	it("招待だけが失敗したら、作ったことと招待できなかったことを両方伝える", async () => {
		const output = await toolAnswering({
			status: "created",
			channel,
			invite: { status: "failed" },
		}).tool.run({ name: "proj-x" }, contextIn("ja"));

		expect(output.created).toBe(true);
		expect(output.invited).toBe(false);
		expect(output.reply).toBe(
			`公開チャンネル #proj-x を作りましたが、あなたを招待できませんでした。チャンネルを開いて参加してください: ${channel.url}`,
		);
	});

	it("招待の scope が足りなければ、作ったことと足りない scope を伝える", async () => {
		const output = await toolAnswering({
			status: "created",
			channel,
			invite: { status: "missing_scope", scope: "channels:manage" },
		}).tool.run({ name: "proj-x" }, contextIn("en"));

		expect(output.invited).toBe(false);
		expect(output.reply).toContain("Created the public channel #proj-x");
		expect(output.reply).toContain("channels:manage");
	});

	it("作る scope が足りなければ、その scope を理由に断り、そのまま投稿させる", async () => {
		const error = await refusal(
			toolAnswering({
				status: "missing_scope",
				scope: "channels:manage",
			}).tool.run({ name: "proj-x" }, contextIn("ja")),
		);

		expect(error.final).toBe(true);
		expect(error.message).toBe(
			"agent の Slack アプリに scope channels:manage が無いため、チャンネルを作れません。Slack アプリの管理者に channels:manage を足してもらってください",
		);
	});

	it("見えないチャンネルに取られた名前は、あることを明かさずに別の名前を頼む", async () => {
		const error = await refusal(
			toolAnswering({ status: "taken" }).tool.run(
				{ name: "secret" },
				contextIn("ja"),
			),
		);

		expect(error.final).toBe(true);
		expect(error.message).toBe(
			"#secret という名前のチャンネルは作れません。別の名前を教えてください",
		);
	});

	it("規則に合わない名前は直し方を返し、モデルに別の名前で呼び直させない", async () => {
		const error = await refusal(
			toolAnswering({
				status: "invalid_name",
				problem: "uppercase",
				max: 80,
			}).tool.run({ name: "Proj-X" }, contextIn("ja")),
		);

		expect(error.final).toBe(true);
		expect(error.message).toContain("大文字は使えません");
		expect(error.message).toContain("proj-x");
	});

	it("作れたか分からなければ、作り直さずに確かめるよう伝える", async () => {
		const { tool, asked } = toolAnswering({ status: "unknown" });

		const error = await refusal(tool.run({ name: "proj-x" }, contextIn("en")));

		expect(asked).toHaveLength(1);
		expect(error.final).toBe(true);
		expect(error.message).toBe(
			"Couldn't tell whether #proj-x was created, and didn't try again. Check whether #proj-x exists before asking again.",
		);
	});

	it("Teams では作れないと伝える", async () => {
		const error = await refusal(
			toolAnswering({ status: "unsupported" }).tool.run(
				{ name: "proj-x" },
				contextIn("ja"),
			),
		);

		expect(error.message).toBe(
			"Teams のチャンネルは作れません。Slack か Discord で頼んでください",
		);
	});
});
