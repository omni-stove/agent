import { describe, expect, it } from "vitest";
import type { Locale } from "../i18n/locale";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import { DRAWING_STALLED_MS, ImageRequestStore, purposeRefusal } from "./store";

function setup(locale: Locale = "ja") {
	let clock = 1000;
	const store = new ImageRequestStore(
		threadDatabase(),
		() => clock++,
		() => locale,
	);
	const request = store.create({
		use: "character",
		purpose: null,
		description: " a knight ",
		aspect: null,
		requestedBy: alice,
	});
	return {
		store,
		request,
		advance: (ms: number) => {
			clock += ms;
		},
	};
}

describe("ImageRequestStore", () => {
	it("目的待ちの依頼を残し、カードのメッセージを覚える", () => {
		const { store, request } = setup();
		expect(request).toEqual({
			id: 1,
			use: "character",
			purpose: null,
			description: "a knight",
			aspect: null,
			references: [],
			offeredImages: [],
			status: "awaiting_details",
			requestedBy: alice,
			cardMessageId: null,
			createdAt: 1000,
			updatedAt: 1000,
		});
		store.rememberCard(1, "M1");
		expect(store.find(1)?.cardMessageId).toBe("M1");
	});

	it("廃止した役割の参照画像は、使い方を選び直せる画像として残す", () => {
		const { store } = setup();
		const { id } = store.create({
			use: "character",
			purpose: null,
			description: "猫",
			aspect: null,
			references: [
				{ image: 1, role: "style" as never },
				{ image: 2, role: "subject" },
			],
			offeredImages: [3],
			requestedBy: alice,
		});
		expect(store.find(id)).toMatchObject({
			references: [{ image: 2, role: "subject" }],
			offeredImages: [1, 3],
		});
	});

	it("用途も説明も分からない依頼は、どの用途でも選べ、説明が入るまで描かない", () => {
		const { store } = setup();
		const { id } = store.create({
			use: null,
			purpose: null,
			description: "  ",
			aspect: null,
			requestedBy: alice,
		});
		expect(store.find(id)).toMatchObject({ use: null, description: null });
		expect(store.choose(id, { choice: "general" }, alice)).toEqual({
			kind: "rejected",
			reason: "何を描くかを入力してください",
		});
		expect(
			store.choose(id, { choice: "general", description: " 猫 " }, alice),
		).toMatchObject({
			kind: "chosen",
			request: { use: "general", purpose: null, description: "猫" },
		});
	});

	it("頼んだ人が用途の目的を選ぶと描く途中になり、二度目の選択は断る", () => {
		const { store } = setup();
		expect(store.choose(1, { choice: "turnaround" }, alice)).toMatchObject({
			kind: "chosen",
			request: { purpose: "turnaround", status: "drawing" },
		});
		expect(store.choose(1, { choice: "standing" }, alice)).toEqual({
			kind: "rejected",
			reason: "この画像の内容はもう決まっています",
		});
		expect(store.settle(1, "drawn")?.status).toBe("drawn");
		expect(store.settle(1, "failed")).toBeNull();
	});

	it("頼んだ人以外の選択、用途にない目的、無い依頼は断る", () => {
		const { store } = setup();
		expect(store.choose(1, { choice: "standing" }, bob)).toEqual({
			kind: "rejected",
			reason: "内容を決められるのは画像を頼んだ人だけです",
		});
		expect(store.choose(1, { choice: "scenery" }, alice)).toEqual({
			kind: "rejected",
			reason: "この用途にはない目的です",
		});
		expect(store.choose(9, { choice: "standing" }, alice)).toEqual({
			kind: "rejected",
			reason: "この画像の依頼は見つかりません",
		});
		expect(store.find(1)?.status).toBe("awaiting_details");
	});

	it("目的と一緒に選んだ形を残し、描き直しでも使う。形を渡さなければ頼まれた形のままにする", () => {
		const { store } = setup();
		expect(
			store.choose(1, { choice: "standing", aspect: "square" }, alice),
		).toMatchObject({
			request: { aspect: "square" },
		});
		store.settle(1, "failed");
		expect(store.retry(1, alice)).toMatchObject({
			request: { aspect: "square" },
		});
		const input = {
			use: "item",
			purpose: null,
			description: "a sword",
			aspect: "portrait",
			requestedBy: alice,
		} as const;
		const kept = store.create(input);
		expect(store.choose(kept.id, { choice: "object" }, alice)).toMatchObject({
			request: { aspect: "portrait" },
		});
		const auto = store.create(input);
		expect(
			store.choose(auto.id, { choice: "object", aspect: null }, alice),
		).toMatchObject({
			request: { aspect: null },
		});
	});

	it("失敗した依頼は、頼んだ人だけが同じ目的で描き直せる", () => {
		const { store } = setup();
		store.choose(1, { choice: "standing" }, alice);
		store.settle(1, "failed");
		expect(store.retry(1, bob)).toEqual({
			kind: "rejected",
			reason: "描き直せるのは画像を頼んだ人だけです",
		});
		expect(store.retry(1, alice)).toMatchObject({
			kind: "chosen",
			request: { purpose: "standing", status: "drawing" },
		});
	});

	it("描いている途中の依頼は、止まったとみなせる時間がたってから描き直せる", () => {
		const { store, advance } = setup();
		store.choose(1, { choice: "standing" }, alice);
		expect(store.retry(1, alice).kind).toBe("rejected");
		advance(DRAWING_STALLED_MS);
		expect(store.retry(1, alice).kind).toBe("chosen");
		expect(store.retry(1, alice).kind).toBe("rejected");
	});

	it("目的待ち・描き終わり・無い依頼は描き直さない", () => {
		const { store } = setup();
		expect(store.retry(1, alice).kind).toBe("rejected");
		store.choose(1, { choice: "standing" }, alice);
		store.settle(1, "drawn");
		expect(store.retry(1, alice).kind).toBe("rejected");
		expect(store.retry(9, alice).kind).toBe("rejected");
	});

	it("purposeRefusal はモーダルを開く前に同じ理由で断る", () => {
		const { request } = setup();
		expect(purposeRefusal(request, alice, "ja")).toBeNull();
		expect(purposeRefusal(request, bob, "ja")).toBe(
			"内容を決められるのは画像を頼んだ人だけです",
		);
		expect(purposeRefusal(null, alice, "ja")).toBe(
			"この画像の依頼は見つかりません",
		);
	});

	it("描いている途中の描き直しは、待つ時間を添えて断る", () => {
		const { store } = setup();
		store.choose(1, { choice: "standing" }, alice);
		expect(store.retry(1, alice)).toEqual({
			kind: "rejected",
			reason: "まだ描いています。10分たっても終わらなければ描き直せます",
		});
		store.settle(1, "drawn");
		expect(store.retry(1, alice)).toEqual({
			kind: "rejected",
			reason: "この画像は描き直せません",
		});
	});

	it("英語のスレッドでは、断る理由を英語で返す", () => {
		const { store, request } = setup("en");
		expect(purposeRefusal(request, bob, "en")).toBe(
			"Only the person who asked for the image can fill in its details",
		);
		expect(store.choose(1, { choice: "scenery" }, alice)).toEqual({
			kind: "rejected",
			reason: "That purpose is not available for this kind of image",
		});
		expect(store.choose(9, { choice: "standing" }, alice)).toEqual({
			kind: "rejected",
			reason: "This image request could not be found",
		});
		const { id } = store.create({
			use: null,
			purpose: null,
			description: null,
			aspect: null,
			requestedBy: alice,
		});
		expect(store.choose(id, { choice: "general" }, alice)).toEqual({
			kind: "rejected",
			reason: "Enter what to draw",
		});
		expect(store.retry(1, bob)).toEqual({
			kind: "rejected",
			reason: "Only the person who asked for the image can redraw it",
		});
		store.choose(1, { choice: "standing" }, alice);
		expect(store.choose(1, { choice: "icon" }, alice)).toEqual({
			kind: "rejected",
			reason: "The details of this image are already decided",
		});
		expect(store.retry(1, alice)).toEqual({
			kind: "rejected",
			reason:
				"Still drawing. If it has not finished in 10 minutes, you can redraw it",
		});
		store.settle(1, "drawn");
		expect(store.retry(1, alice)).toEqual({
			kind: "rejected",
			reason: "This image cannot be redrawn",
		});
	});
});
