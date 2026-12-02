import { describe, expect, it } from "vitest";
import { threadDatabase } from "../questions/thread.test-helper";
import { SlackActionTokens } from "./action-tokens";

describe("SlackActionTokens", () => {
	it("ターンの token を覚え、token の無いターンには同じ人の最後のものを返す", () => {
		const tokens = new SlackActionTokens(threadDatabase(), () => 1);
		expect(tokens.forTurn("U1", undefined)).toBeUndefined();
		expect(tokens.forTurn("U1", "a")).toBe("a");
		expect(tokens.forTurn("U1", undefined)).toBe("a");
		expect(tokens.forTurn("U1", "b")).toBe("b");
		expect(tokens.forTurn("U1", undefined)).toBe("b");
		expect(tokens.forTurn("U2", undefined)).toBeUndefined();
	});
});
