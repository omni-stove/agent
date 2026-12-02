import { describe, expect, it } from "vitest";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import { DRAWING_STALLED_MS, ImageRequestStore, purposeRefusal } from "./store";

function setup() {
	let clock = 1000;
	const store = new ImageRequestStore(threadDatabase(), () => clock++);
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
	it("目的待ちの依頼を残し、カードのメッセージを覚える", () => {
		const { store, request } = setup();
		expect(request).toEqual({
			id: 1,
			use: "character",
			description: "a knight",
			aspect: null,
			purpose: null,
			status: "awaiting_purpose",
			requestedBy: alice,
			cardMessageId: null,
			createdAt: 1000,
			updatedAt: 1000,
		});
		store.rememberCard(1, "M1");
		expect(store.find(1)?.cardMessageId).toBe("M1");
	});

	it("説明が空の依頼は残さない", () => {
		const { store } = setup();
		expect(() =>
			store.create({
				use: "item",
				description: "  ",
				aspect: null,
				requestedBy: alice,
			}),
		).toThrow(RangeError);
	});

	it("頼んだ人が用途の目的を選ぶと描く途中になり、二度目の選択は断る", () => {
		const { store } = setup();
		expect(store.choose(1, "turnaround", alice)).toMatchObject({
			kind: "chosen",
			request: { purpose: "turnaround", status: "drawing" },
		});
		expect(store.choose(1, "standing", alice)).toEqual({
			kind: "rejected",
			reason: "この画像はもう目的が選ばれています",
		});
		expect(store.settle(1, "drawn")?.status).toBe("drawn");
		expect(store.settle(1, "failed")).toBeNull();
	});

	it("頼んだ人以外の選択、用途にない目的、無い依頼は断る", () => {
		const { store } = setup();
		expect(store.choose(1, "standing", bob)).toEqual({
			kind: "rejected",
			reason: "目的を選べるのは画像を頼んだ人だけです",
		});
		expect(store.choose(1, "scenery", alice)).toEqual({
			kind: "rejected",
			reason: "この用途にはない目的です",
		});
		expect(store.choose(9, "standing", alice)).toEqual({
			kind: "rejected",
			reason: "この画像の依頼は見つかりません",
		});
		expect(store.find(1)?.status).toBe("awaiting_purpose");
	});

	it("目的と一緒に選んだ形を残し、描き直しでも使う。形を渡さなければ頼まれた形のままにする", () => {
		const { store } = setup();
		expect(store.choose(1, "standing", alice, "square")).toMatchObject({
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
		expect(store.choose(kept.id, "object", alice)).toMatchObject({
			request: { aspect: "portrait" },
		});
		const auto = store.create(input);
		expect(store.choose(auto.id, "object", alice, null)).toMatchObject({
			request: { aspect: null },
		});
	});

	it("失敗した依頼は、頼んだ人だけが同じ目的で描き直せる", () => {
		const { store } = setup();
		store.choose(1, "standing", alice);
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
		store.choose(1, "standing", alice);
		expect(store.retry(1, alice).kind).toBe("rejected");
		advance(DRAWING_STALLED_MS);
		expect(store.retry(1, alice).kind).toBe("chosen");
		expect(store.retry(1, alice).kind).toBe("rejected");
	});

	it("目的待ち・描き終わり・無い依頼は描き直さない", () => {
		const { store } = setup();
		expect(store.retry(1, alice).kind).toBe("rejected");
		store.choose(1, "standing", alice);
		store.settle(1, "drawn");
		expect(store.retry(1, alice).kind).toBe("rejected");
		expect(store.retry(9, alice).kind).toBe("rejected");
	});

	it("purposeRefusal はモーダルを開く前に同じ理由で断る", () => {
		const { request } = setup();
		expect(purposeRefusal(request, alice)).toBeNull();
		expect(purposeRefusal(request, bob)).toBe(
			"目的を選べるのは画像を頼んだ人だけです",
		);
		expect(purposeRefusal(null, alice)).toBe("この画像の依頼は見つかりません");
	});
});
