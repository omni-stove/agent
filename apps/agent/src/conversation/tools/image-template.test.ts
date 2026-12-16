import { describe, expect, it } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import { D1ImageTemplateStore } from "../../images/templates";
import type { ChatUser, ToolContext } from "../../types";
import {
	type ImageTemplateInput,
	imageTemplateTool,
	MAX_TEMPLATE_DESCRIPTION_LENGTH,
	MAX_TEMPLATE_NAME_LENGTH,
} from "./image-template";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const context = { user: alice, locale: "ja" } as ToolContext;

function setup() {
	const { db, sqlite } = fakeD1();
	const storeOf = (channelId: string) =>
		new D1ImageTemplateStore(db, { platform: "slack", channelId }, () => 1000);
	const templates = storeOf("C0DEV");
	const tool = imageTemplateTool({ templates });
	return {
		sqlite,
		templates,
		storeOf,
		run: (input: ImageTemplateInput) => tool.run(input, context),
	};
}

const BANNER = {
	operation: "save",
	name: "バナー",
	description: "フラットな塗りで青基調",
	aspect: "landscape",
} as const;

describe("image_template", () => {
	it("save で残し、list で同じチャンネルのものだけを返す", async () => {
		const t = setup();
		expect((await t.run(BANNER)).reply).toBe(
			"画像のテンプレート「バナー」を保存しました（横長・フラットな塗りで青基調）。このチャンネルで「バナーのテンプレートで〇〇を描いて」と頼めます",
		);
		const listed = await t.run({ operation: "list" });
		expect(listed.reply).toBe(
			"このチャンネルの画像のテンプレートは 1 件です\n- **バナー**: 横長・フラットな塗りで青基調",
		);
		expect(listed.templates).toEqual([
			{
				name: "バナー",
				use: null,
				purpose: null,
				description: "フラットな塗りで青基調",
				aspect: "landscape",
			},
		]);
		expect(await t.storeOf("C0OTHER").list()).toEqual([]);
		expect(
			t.sqlite.prepare("SELECT updated_by FROM image_templates").get(),
		).toEqual({ updated_by: "U0ALICE" });
	});

	it("1 件も無ければ、無いと答える", async () => {
		expect((await setup().run({ operation: "list" })).reply).toBe(
			"このチャンネルに画像のテンプレートはまだありません",
		);
	});

	it("同じ名前では上書きしない。大文字小文字・全角半角・前後の空白の違いは同じ名前とみなす", async () => {
		const t = setup();
		await t.run({ ...BANNER, name: "SNS banner" });
		await expect(
			t.run({ ...BANNER, name: " ｓｎｓ  Banner ", description: "別物" }),
		).rejects.toThrow("もうあります");
		expect(await t.templates.find("sns banner")).toMatchObject({
			name: "SNS banner",
			description: "フラットな塗りで青基調",
		});
	});

	it("目的だけ言われたら、その用途も残す", async () => {
		const t = setup();
		const { templates } = await t.run({
			operation: "save",
			name: "三面図",
			purpose: "turnaround",
		});
		expect(templates[0]).toMatchObject({
			use: "character",
			purpose: "turnaround",
		});
	});

	it("update は言われたところだけを変え、用途が変われば合わない目的を外す", async () => {
		const t = setup();
		await t.run({ ...BANNER, purpose: "icon" });
		expect(
			(await t.run({ operation: "update", name: "バナー", aspect: "square" }))
				.templates,
		).toEqual([
			{
				name: "バナー",
				use: "character",
				purpose: "icon",
				description: "フラットな塗りで青基調",
				aspect: "square",
			},
		]);
		await t.run({ operation: "update", name: "バナー", use: "background" });
		expect(await t.templates.find("バナー")).toMatchObject({
			use: "background",
			purpose: null,
			aspect: "square",
		});
	});

	it("delete は消した内容を返し、無い名前ならある名前を教える", async () => {
		const t = setup();
		await t.run(BANNER);
		await expect(t.run({ operation: "delete", name: "ロゴ" })).rejects.toThrow(
			"「バナー」",
		);
		expect((await t.run({ operation: "delete", name: "バナー" })).reply).toBe(
			"画像のテンプレート「バナー」を削除しました（横長・フラットな塗りで青基調）",
		);
		expect(await t.templates.list()).toEqual([]);
	});

	it.each<[string, ImageTemplateInput, string]>([
		["名前が無い", { ...BANNER, name: " " }, "名前がありません"],
		[
			"名前が長い",
			{ ...BANNER, name: "a".repeat(MAX_TEMPLATE_NAME_LENGTH + 1) },
			"文字以内",
		],
		[
			"説明が長い",
			{
				...BANNER,
				description: "a".repeat(MAX_TEMPLATE_DESCRIPTION_LENGTH + 1),
			},
			"文字以内",
		],
		["中身が無い", { operation: "save", name: "空" }, "残す内容がありません"],
		[
			"用途にない目的",
			{ ...BANNER, use: "item", purpose: "scenery" },
			"この用途にはない目的",
		],
		["知らない operation", { operation: "copy" as never }, "operation は"],
	])("%sなら断る", async (_, input, message) => {
		await expect(setup().run(input)).rejects.toThrow(message);
	});

	it("変える内容の無い update は断る", async () => {
		const t = setup();
		await t.run(BANNER);
		await expect(
			t.run({ operation: "update", name: "バナー" }),
		).rejects.toThrow("変える内容がありません");
	});
});
