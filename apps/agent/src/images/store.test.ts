import { describe, expect, it } from "vitest";
import type { Locale } from "../i18n/locale";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import { DRAWING_STALLED_MS, detailsRefusal, ImageRequestStore } from "./store";

/** What the thread gives for the template `name`, or for none. */
const drawn = (name: string | null) => ({
	use: name === null ? ("general" as const) : ("character" as const),
	template:
		name === null
			? null
			: {
					name,
					use: "character" as const,
					description: "full body",
					aspect: "square" as const,
				},
});

function setup(locale: Locale = "ja") {
	let clock = 1000;
	const store = new ImageRequestStore(
		threadDatabase(),
		() => clock++,
		() => locale,
	);
	const request = store.create({
		use: "character",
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
	it("内容待ちの依頼を残し、カードのメッセージを覚える", () => {
		const { store, request } = setup();
		expect(request).toEqual({
			id: 1,
			use: "character",
			template: null,
			templateDescription: null,
			prompt: null,
			draft: null,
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
			description: "  ",
			aspect: null,
			requestedBy: alice,
		});
		expect(store.find(id)).toMatchObject({ use: null, description: null });
		expect(store.choose(id, {}, alice, drawn(null))).toEqual({
			kind: "rejected",
			reason: "何を描くかを入力してください",
		});
		expect(
			store.choose(id, { description: " 猫 " }, alice, drawn(null)),
		).toMatchObject({
			kind: "chosen",
			request: { use: "general", description: "猫" },
		});
	});

	it("頼んだ人がテンプレートを選ぶと描く途中になり、二度目の選択は断る", () => {
		const { store } = setup();
		expect(store.choose(1, {}, alice, drawn("turnaround"))).toMatchObject({
			kind: "chosen",
			request: { template: "turnaround", status: "drawing" },
		});
		expect(store.choose(1, {}, alice, drawn("standing"))).toEqual({
			kind: "rejected",
			reason: "この画像の内容はもう決まっています",
		});
		expect(store.settle(1, "drawn")?.status).toBe("drawn");
		expect(store.settle(1, "failed")).toBeNull();
	});

	it("頼んだ人以外の選択と、無い依頼は断る", () => {
		const { store } = setup();
		expect(store.choose(1, {}, bob, drawn("standing"))).toEqual({
			kind: "rejected",
			reason: "内容を決められるのは画像を頼んだ人だけです",
		});
		expect(store.choose(9, {}, alice, drawn("standing"))).toEqual({
			kind: "rejected",
			reason: "この画像の依頼は見つかりません",
		});
		expect(store.find(1)?.status).toBe("awaiting_details");
	});

	it("選んだ形を残し、描き直しでも使う。形を渡さなければ頼まれた形のままにする", () => {
		const { store } = setup();
		expect(
			store.choose(1, { aspect: "square" }, alice, drawn("standing")),
		).toMatchObject({
			request: { aspect: "square" },
		});
		store.settle(1, "failed");
		expect(store.retry(1, alice)).toMatchObject({
			request: { aspect: "square" },
		});
		const input = {
			use: "item",
			description: "a sword",
			aspect: "portrait",
			requestedBy: alice,
		} as const;
		const kept = store.create(input);
		expect(store.choose(kept.id, {}, alice, drawn("object"))).toMatchObject({
			request: { aspect: "portrait" },
		});
		const auto = store.create(input);
		expect(
			store.choose(auto.id, { aspect: null }, alice, drawn("object")),
		).toMatchObject({
			request: { aspect: "square" },
		});
	});

	it("失敗した依頼は、頼んだ人だけが同じテンプレートで描き直せる", () => {
		const { store } = setup();
		store.choose(1, {}, alice, drawn("standing"));
		store.settle(1, "failed");
		expect(store.retry(1, bob)).toEqual({
			kind: "rejected",
			reason: "描き直せるのは画像を頼んだ人だけです",
		});
		expect(store.retry(1, alice)).toMatchObject({
			kind: "chosen",
			request: { template: "standing", status: "drawing" },
		});
	});

	it("描いている途中の依頼は、止まったとみなせる時間がたってから描き直せる", () => {
		const { store, advance } = setup();
		store.choose(1, {}, alice, drawn("standing"));
		expect(store.retry(1, alice).kind).toBe("rejected");
		advance(DRAWING_STALLED_MS);
		expect(store.retry(1, alice).kind).toBe("chosen");
		expect(store.retry(1, alice).kind).toBe("rejected");
	});

	it("内容待ち・描き終わり・無い依頼は描き直さない", () => {
		const { store } = setup();
		expect(store.retry(1, alice).kind).toBe("rejected");
		store.choose(1, {}, alice, drawn("standing"));
		store.settle(1, "drawn");
		expect(store.retry(1, alice).kind).toBe("rejected");
		expect(store.retry(9, alice).kind).toBe("rejected");
	});

	it("描いたプロンプトを残し、カードが出ている間だけ同じプロンプトで描き直せる", () => {
		const { store } = setup();
		store.choose(1, {}, alice, drawn("standing"));
		expect(store.settle(1, "drawn", "a knight, full body")).toMatchObject({
			prompt: "a knight, full body",
		});
		expect(store.retry(1, alice).kind).toBe("rejected");
		store.rememberCard(1, "M1");
		expect(store.retry(1, bob).kind).toBe("rejected");
		expect(store.retry(1, alice)).toMatchObject({
			kind: "chosen",
			request: { status: "drawing", prompt: "a knight, full body" },
		});
		expect(store.settle(1, "drawn")).toMatchObject({
			prompt: "a knight, full body",
		});
	});

	it("closeRedraws は描き終わった依頼のカードを返して忘れ、それからは描き直さない", () => {
		const { store } = setup();
		const other = store.create({
			use: "item",
			description: "a sword",
			aspect: null,
			requestedBy: alice,
		});
		store.rememberCard(other.id, "M0");
		const kept = store.recordDrawn({
			use: "character",
			description: "a knight",
			aspect: "square",
			template: null,
			references: [{ image: 2, role: "subject" }],
			prompt: "a knight",
			requestedBy: alice,
		});
		expect(kept).toMatchObject({
			status: "drawn",
			prompt: "a knight",
			aspect: "square",
			references: [{ image: 2, role: "subject" }],
		});
		store.rememberCard(kept.id, "M1");
		expect(store.closeRedraws()).toMatchObject([
			{ id: kept.id, cardMessageId: "M1" },
		]);
		expect(store.closeRedraws()).toEqual([]);
		expect(store.find(other.id)?.cardMessageId).toBe("M0");
		expect(store.retry(kept.id, alice)).toEqual({
			kind: "rejected",
			reason: "この画像は描き直せません",
		});
	});

	it("detailsRefusal はモーダルを開く前に同じ理由で断る", () => {
		const { request } = setup();
		expect(detailsRefusal(request, alice, "ja")).toBeNull();
		expect(detailsRefusal(request, bob, "ja")).toBe(
			"内容を決められるのは画像を頼んだ人だけです",
		);
		expect(detailsRefusal(null, alice, "ja")).toBe(
			"この画像の依頼は見つかりません",
		);
	});

	it("描いている途中の描き直しは、待つ時間を添えて断る", () => {
		const { store } = setup();
		store.choose(1, {}, alice, drawn("standing"));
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
		expect(detailsRefusal(request, bob, "en")).toBe(
			"Only the person who asked for the image can fill in its details",
		);
		expect(store.choose(9, {}, alice, drawn("standing"))).toEqual({
			kind: "rejected",
			reason: "This image request could not be found",
		});
		const { id } = store.create({
			use: null,
			description: null,
			aspect: null,
			requestedBy: alice,
		});
		expect(store.choose(id, {}, alice, drawn(null))).toEqual({
			kind: "rejected",
			reason: "Enter what to draw",
		});
		expect(store.retry(1, bob)).toEqual({
			kind: "rejected",
			reason: "Only the person who asked for the image can redraw it",
		});
		store.choose(1, {}, alice, drawn("standing"));
		expect(store.choose(1, {}, alice, drawn("icon"))).toEqual({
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
