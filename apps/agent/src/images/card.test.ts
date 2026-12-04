import { describe, expect, it } from "vitest";
import type { ChatUser } from "../types";
import { imageRequestCard, purposeModal } from "./card";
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
		purpose: null,
		status: "awaiting_details",
		requestedBy: alice,
		cardMessageId: "CARD",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

describe("英語のスレッドの画像のカードとモーダル", () => {
	it("内容を待つカードは、用途と頼み方を英語で示す", () => {
		const modal = imageRequestCard(request({ use: "item" }), "en");
		expect(modal).toMatchObject({ title: "I'll draw an item image" });
		const text = JSON.stringify(modal);
		expect(text).toContain("Fill in what is missing and I'll draw it");
		expect(text).toContain("Fill in details");
		expect(text).not.toMatch(JAPANESE);
		expect(imageRequestCard(request({ use: null }), "en")).toMatchObject({
			title: "What kind of image should I draw?",
		});
	});

	it("内容が決まった後のカードは、描いているか・描いたか・描けなかったかを英語で示す", () => {
		const card = (status: ImageRequestRecord["status"]) =>
			imageRequestCard(request({ purpose: "standing", status }), "en");
		expect(card("drawing")).toMatchObject({
			title: "Drawing the standing art",
		});
		expect(card("drawn")).toMatchObject({ title: "Drew the standing art" });
		const failed = JSON.stringify(card("failed"));
		expect(card("failed")).toMatchObject({
			title: "Could not draw the standing art",
		});
		expect(failed).toContain("Character image");
		expect(failed).toContain("Redraw");
		expect(failed).not.toMatch(JAPANESE);
	});

	it("モーダルの見出し・項目・選択肢を英語で出し、値は言語によらない", () => {
		const modal = purposeModal(
			request({ use: "background", aspect: "square" }),
			"slack:C1:1.1",
			["background"],
			"en",
		);
		expect(modal).toMatchObject({ title: "Background image" });
		const text = JSON.stringify(modal);
		expect(text).toContain('"Draw"');
		expect(text).toContain(
			"e.g. A silver-haired knight in a blue cloak, with a calm expression",
		);
		const [purpose, description, aspect] = modal.children;
		expect(purpose).toMatchObject({
			label: "Purpose",
			options: [
				{ label: "Outdoor scenery", value: "scenery" },
				{ label: "Interior", value: "interior" },
			],
		});
		expect(description).toMatchObject({ label: "What to draw" });
		expect(aspect).toMatchObject({
			label: "Shape",
			initialOption: "square",
			options: [
				{ label: "Auto (fit the purpose)", value: "auto" },
				{ label: "Square", value: "square" },
				{ label: "Portrait", value: "portrait" },
				{ label: "Landscape", value: "landscape" },
			],
		});
		expect(text).not.toMatch(JAPANESE);
	});

	it("用途の分からないモーダルの見出しは Image", () => {
		expect(
			purposeModal(request({ use: null }), "slack:C1:1.1", ["general"], "en"),
		).toMatchObject({ title: "Image" });
	});
});

describe("orderLabel", () => {
	it("目的・用途・どちらも無い依頼を、スレッドの言語の名前で呼ぶ", () => {
		expect(orderLabel({ use: "item", purpose: "object_views" }, "ja")).toBe(
			"三面図",
		);
		expect(orderLabel({ use: "item", purpose: "object_views" }, "en")).toBe(
			"Three-view sheet",
		);
		expect(orderLabel({ use: "background", purpose: null }, "en")).toBe(
			"Background",
		);
		expect(orderLabel({ use: "character", purpose: "scenery" }, "en")).toBe(
			"Character",
		);
		expect(orderLabel({ use: null, purpose: null }, "ja")).toBe("画像");
		expect(orderLabel({ use: null, purpose: null }, "en")).toBe("Image");
	});
});
