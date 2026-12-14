import { describe, expect, it } from "vitest";
import { splitMessage } from "./split-message";

describe("splitMessage", () => {
	it("収まる文はそのまま1つで返す", () => {
		expect(splitMessage("短い答え", 2000)).toEqual(["短い答え"]);
	});

	it("長い文は段落の切れ目で上限以内に分け、欠けずに並べる", () => {
		const paragraph = (index: number) => `${index}: ${"あ".repeat(400)}`;
		const paragraphs = Array.from({ length: 12 }, (_, i) => paragraph(i));
		const parts = splitMessage(paragraphs.join("\n\n"), 2000);
		expect(parts.length).toBeGreaterThan(1);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(2000);
		}
		expect(parts.join("\n\n")).toBe(paragraphs.join("\n\n"));
	});

	it("段落の無い文は行の切れ目で、行の無い文は上限で分ける", () => {
		const lines = Array.from({ length: 30 }, () => "い".repeat(99));
		const byLine = splitMessage(lines.join("\n"), 1000);
		expect(byLine.every((part) => part.length <= 1000)).toBe(true);
		expect(byLine.join("\n")).toBe(lines.join("\n"));

		const word = "う".repeat(2500);
		expect(splitMessage(word, 1000)).toEqual([
			"う".repeat(1000),
			"う".repeat(1000),
			"う".repeat(500),
		]);
	});

	it("コードブロックの途中で分かれるときは閉じ、次の部分で同じ言語で開き直す", () => {
		const code = Array.from({ length: 40 }, (_, index) => `line(${index});`);
		const text = `説明です。\n\`\`\`ts\n${code.join("\n")}\n\`\`\`\n終わり。`;
		const parts = splitMessage(text, 200);
		expect(parts.length).toBeGreaterThan(1);
		for (const part of parts) {
			expect(part.length).toBeLessThanOrEqual(200);
			const fences = part.split("\n").filter((row) => row.startsWith("```"));
			expect(fences.length % 2).toBe(0);
		}
		expect(parts[1]?.startsWith("```ts\n")).toBe(true);
		const lines = parts.join("\n").split("\n");
		for (const line of code) {
			expect(lines).toContain(line);
		}
		expect(parts.at(-1)?.endsWith("終わり。")).toBe(true);
	});
});
