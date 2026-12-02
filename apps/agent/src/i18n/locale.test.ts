import { describe, expect, expectTypeOf, it } from "vitest";
import {
	DEFAULT_LOCALE,
	detectLocale,
	dictionary,
	parseLocale,
} from "./locale";

describe("detectLocale", () => {
	it("ひらがな・カタカナ・漢字のある投稿は日本語", () => {
		expect(detectLocale("<@U0123> ログイン画面を作り直したい")).toBe("ja");
		expect(detectLocale("PR を見て")).toBe("ja");
	});

	it("日本語の文字が無くラテン文字の語のある投稿は英語", () => {
		expect(detectLocale("<@U0123> Please redo the login page")).toBe("en");
		expect(detectLocale("@agent ok :thumbsup:")).toBe("en");
	});

	it("URL だけの投稿は判別しない", () => {
		expect(detectLocale("https://github.com/omni-stove/agent/pull/1")).toBe(
			null,
		);
		expect(
			detectLocale("<https://example.com/docs|example.com/docs>"),
		).toBeNull();
	});

	it("コードの中の英語は数えず、コードの外の日本語で判別する", () => {
		expect(
			detectLocale("この関数が落ちます\n```ts\nconst value = read();\n```"),
		).toBe("ja");
		expect(detectLocale("`npm run build` が通らない")).toBe("ja");
		expect(detectLocale("```\nthrow new Error()\n```")).toBeNull();
	});

	it("メンションと絵文字だけの投稿は判別しない", () => {
		expect(detectLocale("<@U0123>")).toBeNull();
		expect(detectLocale("<@U0123|agent> <!here> :tada: 🎉")).toBeNull();
		expect(detectLocale("<at>agent</at>")).toBeNull();
		expect(detectLocale("")).toBeNull();
	});
});

describe("parseLocale", () => {
	it("対応する言語だけを受け取る", () => {
		expect(parseLocale("ja")).toBe("ja");
		expect(parseLocale("en")).toBe("en");
		expect(parseLocale("fr")).toBeNull();
		expect(parseLocale(undefined)).toBeNull();
		expect(DEFAULT_LOCALE).toBe("ja");
	});
});

describe("dictionary", () => {
	it("言語の文言を返し、英語に欠けがあるとコンパイルが通らない", () => {
		const words = dictionary({
			ja: { done: "完了", count: (n: number) => `${n} 件` },
			en: { done: "Done", count: (n: number) => `${n} items` },
		});
		expect(words("ja").count(2)).toBe("2 件");
		expect(words("en").done).toBe("Done");
		expectTypeOf(words("en").done).toEqualTypeOf<string>();

		// @ts-expect-error `en` lacks `count`.
		dictionary({ ja: { done: "完了", count: "件" }, en: { done: "Done" } });
	});
});
