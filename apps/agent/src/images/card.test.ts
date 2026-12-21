import { describe, expect, it } from "vitest";
import type { ChatUser } from "../types";
import {
	detailsModal,
	imageRequestCard,
	parsePromptFields,
	parseTemplateField,
} from "./card";
import { orderLabel } from "./draw";
import type { ImageRequestRecord } from "./store";

const alice: ChatUser = { platform: "slack", userId: "U1" };
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

function request(
	overrides: Partial<ImageRequestRecord> = {},
): ImageRequestRecord {
	return {
		id: 1,
		use: "character",
		description: null,
		aspect: null,
		references: [],
		offeredImages: [],
		template: null,
		templateDescription: null,
		prompt: null,
		draft: null,
		status: "awaiting_details",
		requestedBy: alice,
		cardMessageId: "CARD",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

describe("英語のスレッドの画像のカードとモーダル", () => {
	it("内容を待つカードは、題も説明もなく、画像の詳細を入力するボタンだけを英語で示す", () => {
		const card = imageRequestCard(request({ use: "item" }), "en");
		expect(card.title).toBeUndefined();
		const text = JSON.stringify(card);
		expect(text).toContain("Enter image details");
		expect(text).not.toMatch(JAPANESE);
	});

	it("内容が決まった後のカードは、描いているか・描いたか・描けなかったかを英語で示す", () => {
		const card = (status: ImageRequestRecord["status"]) =>
			imageRequestCard(request({ status }), "en");
		expect(card("drawing")).toMatchObject({
			title: "Drawing the character",
		});
		expect(card("drawn")).toMatchObject({ title: "Drew the character" });
		const failed = JSON.stringify(card("failed"));
		expect(card("failed")).toMatchObject({
			title: "Could not draw the character",
		});
		expect(failed).toContain("Redraw");
		expect(failed).not.toMatch(JAPANESE);
	});

	it("モーダルの見出し・項目・選択肢を英語で出し、値は言語によらない", () => {
		const modal = detailsModal(
			request({ use: "background", aspect: "square" }),
			"slack:C1:1.1",
			"en",
		);
		expect(modal).toMatchObject({ title: "Background image" });
		const text = JSON.stringify(modal);
		expect(text).toContain('"Draw"');
		expect(text).toContain(
			"e.g. A silver-haired knight in a blue cloak, with a calm expression",
		);
		const [, description, aspect] = modal.children;
		expect(description).toMatchObject({ label: "What to draw" });
		expect(aspect).toMatchObject({
			label: "Shape",
			initialOption: "square",
			options: [
				{ label: "Auto", value: "auto" },
				{ label: "Square", value: "square" },
				{ label: "Portrait", value: "portrait" },
				{ label: "Landscape", value: "landscape" },
			],
		});
		expect(text).not.toMatch(JAPANESE);
	});

	it("用途の分からないモーダルの見出しは Image", () => {
		expect(
			detailsModal(request({ use: null }), "slack:C1:1.1", "en"),
		).toMatchObject({ title: "Image" });
	});
});

describe("テンプレートのあるモーダル", () => {
	const template = (name: string) => ({
		name,
		use: null,
		description: `${name}の画風`,
		aspect: null,
	});
	const modalOf = (
		platform: "slack" | "discord",
		count: number,
		picked: string | null,
	) =>
		detailsModal(
			request({
				template: picked,
				requestedBy: { platform, userId: "U1" },
			}),
			"slack:C1:1.1",
			"ja",
			undefined,
			{
				templates: Array.from({ length: count }, (_, i) => template(`T${i}`)),
				defaultTemplate: "T1",
			},
		).children;

	it("複数のテンプレートから選べ、依頼のテンプレートを選んだ状態で開き", () => {
		const [select, button, description, suggest, aspect] = modalOf(
			"slack",
			2,
			"T1",
		);
		expect(button).toMatchObject({ label: "テンプレートを登録" });
		expect(select).toEqual({
			type: "select",
			id: "template",
			label: "テンプレート",
			initialOption: "template:T1",
			options: [
				{ label: "使わない", value: "none" },
				{
					label: "T1（このチャンネルのデフォルト）",
					value: "template:T1",
					description: "T1の画風",
				},
				{ label: "T0", value: "template:T0", description: "T0の画風" },
			],
		});
		expect(description).toMatchObject({ initialValue: undefined });
		expect(suggest).toMatchObject({ label: "プロンプトを作る" });
		expect(aspect).toMatchObject({ id: "aspect" });
	});

	it.each([
		["slack", 100, 51],
		["discord", 25, 126],
	] as const)(
		"%s の選択肢の上限 %d 件に収め、選んだものは残し、出せない件数を示す",
		(platform, max, hidden) => {
			const [select] = modalOf(platform, 150, "T149");
			expect(select).toMatchObject({
				initialOption: "template:T149",
				label: `テンプレート（ほか ${hidden} 件は名前を挙げて頼めます）`,
			});
			expect((select as { options: unknown[] }).options).toHaveLength(max);
		},
	);

	it("Discord でも、参照画像 2 枚の欄が入るよう 3 個に収める", () => {
		expect(
			modalOf("discord", 1, null).map((child) => "id" in child && child.id),
		).toEqual(["template", "description", "aspect"]);
	});

	it("選ばれた値から名前を読む", () => {
		expect(parseTemplateField("template:none")).toBe("none");
		expect(parseTemplateField("none")).toBe(null);
		expect(parseTemplateField(undefined)).toBe(null);
	});
});

describe("詳細のモーダルで作るプロンプト", () => {
	const banner = {
		name: "バナー",
		use: null,
		description: "[hair]",
		aspect: null,
	};
	const offered = { templates: [banner], defaultTemplate: null };
	const draft = (prompt: string | null) => ({
		id: 2,
		use: "character" as const,
		description: "騎士",
		aspect: null,
		template: "バナー",
		templateDescription: "[hair]",
		references: [],
		prompt,
	});
	const modalOf = (
		record: ImageRequestRecord,
		notice: string | null = null,
		platform: "slack" | "discord" = "slack",
	) =>
		detailsModal(
			{ ...record, requestedBy: { platform, userId: "U1" } },
			"slack:C1:1.1",
			"ja",
			undefined,
			offered,
			notice,
		);
	const inputsOf = (modal: ReturnType<typeof modalOf>) =>
		modal.children.flatMap((child) =>
			child.type === "text_input" ? [child] : [],
		);

	it("Slack でテンプレートがあれば作るボタンを置き、Discord には置かない", () => {
		const ids = inputsOf(modalOf(request())).map(({ id }) => id);
		expect(ids).toContain("image:suggest_prompt");
		expect(ids.some((id) => id.startsWith("prompt:"))).toBe(false);
		expect(
			inputsOf(modalOf(request(), null, "discord")).map(({ id }) => id),
		).not.toContain("image:suggest_prompt");
	});

	it("作ったプロンプトを入力欄に出し、長ければ分けて、送信で元に戻す", () => {
		const prompt = `${"a".repeat(2900)}\n\n${"b".repeat(2900)}\n${"c".repeat(50)}`;
		const modal = modalOf(request({ draft: draft(prompt) }));
		const inputs = inputsOf(modal).filter(({ id }) => id.startsWith("prompt:"));
		expect(inputs).toHaveLength(2);
		expect(inputs.every(({ optional }) => optional)).toBe(true);
		expect(
			inputs.every(({ initialValue }) => (initialValue?.length ?? 0) <= 3000),
		).toBe(true);
		expect(
			parsePromptFields(
				Object.fromEntries(
					inputs.map(({ id, initialValue }) => [id, initialValue ?? ""]),
				),
			),
		).toBe(prompt);
		expect(JSON.stringify(modal)).toContain("プロンプトを作り直す");
	});

	it("作っている間や作れなかったときは、プロンプトの代わりにそう伝える", () => {
		const modal = modalOf(request({ draft: draft("old") }), "作っています");
		expect(JSON.stringify(modal)).toContain("作っています");
		expect(inputsOf(modal).some(({ id }) => id.startsWith("prompt:"))).toBe(
			false,
		);
		expect(parsePromptFields({})).toBe(null);
	});
});

describe("orderLabel", () => {
	it("用途か、それも無い依頼を、スレッドの言語の名前で呼ぶ", () => {
		expect(orderLabel({ use: "background" }, "en")).toBe("Background");
		expect(orderLabel({ use: null }, "ja")).toBe("画像");
		expect(orderLabel({ use: null }, "en")).toBe("Image");
	});
});
