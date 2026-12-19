import { describe, expect, it } from "vitest";
import { type NameEntry, normalizeName, rankByName } from "./names";

const noId = () => null;

const entry = (id: string, ...names: string[]): NameEntry<string> => ({
	item: id,
	id,
	names,
});

describe("normalizeName", () => {
	it.each([
		["デザインチーム", "デザイン"],
		["ＤＥＳＩＧＮ　Ｔｅａｍ", "design"],
		["@design-team", "design"],
		["田中さん", "田中"],
		["ﾀﾅｶ さん", "タナカ"],
		["開発チームの皆さん", "開発"],
		["taro.tanaka", "tarotanaka"],
	])("%s は %s と同じに扱う", (written, normalized) => {
		expect(normalizeName(written)).toBe(normalized);
	});

	it("付け足しの言葉だけの名前は、そのまま残す", () => {
		expect(normalizeName("チーム")).toBe("チーム");
	});
});

describe("rankByName", () => {
	it("完全に一致するものがあれば、部分一致より優先する", () => {
		const ranked = rankByName(
			["design"],
			[
				entry("A", "design"),
				entry("B", "design-ops"),
				entry("C", "web design"),
			],
			noId,
		);
		expect(ranked).toEqual({ exact: ["A"], partial: [], near: [] });
	});

	it("部分一致は、名前の語・先頭・途中の順に並べる", () => {
		const ranked = rankByName(
			["tanaka"],
			[
				entry("middle", "mrtanakaxyz"),
				entry("prefix", "tanakayama"),
				entry("word", "Taro Tanaka"),
			],
			noId,
		);
		expect(ranked.partial).toEqual(["word", "prefix", "middle"]);
	});

	it("1 文字の名前は、語として一致するときだけ部分一致にする", () => {
		const ranked = rankByName(
			["林"],
			[entry("A", "林 太郎"), entry("B", "小林 花子")],
			noId,
		);
		expect(ranked.partial).toEqual(["A"]);
	});

	it("説明は部分一致にだけ使う", () => {
		const ranked = rankByName(
			["フロントエンド"],
			[
				{
					item: "A",
					id: "A",
					names: ["web"],
					descriptions: ["フロントエンドの開発"],
				},
			],
			noId,
		);
		expect(ranked).toEqual({ exact: [], partial: ["A"], near: [] });
	});

	it("一致が無ければ、綴りの近いものを返す", () => {
		const ranked = rankByName(
			["desing"],
			[entry("A", "design"), entry("B", "sales")],
			noId,
		);
		expect(ranked).toEqual({ exact: [], partial: [], near: ["A"] });
	});

	it("ID を読めた問い合わせは、その ID のものにだけ一致する", () => {
		const ranked = rankByName(
			["<@U1>"],
			[entry("U1", "alice"), entry("U2", "U1")],
			(query) => /^<@(U\d)>$/.exec(query)?.[1] ?? null,
		);
		expect(ranked.exact).toEqual(["U1"]);
	});
});
