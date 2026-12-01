import { describe, expect, it } from "vitest";
import { threadDatabase } from "../questions/thread.test-helper";
import { ThreadHistory } from "./history";

const alice = { platform: "slack", userId: "U0ALICE" } as const;

describe("ThreadHistory", () => {
	it("投稿のあとに返信を記録し、最新の件数を古い順に返す", () => {
		let time = 100;
		const history = new ThreadHistory(threadDatabase(), () => time++);
		history.record(alice, ["一つ目", "二つ目"], "返信");
		history.record(alice, ["三つ目"], null);

		expect(history.recent(10)).toEqual([
			{ role: "user", user: alice, text: "一つ目", at: 100 },
			{ role: "user", user: alice, text: "二つ目", at: 100 },
			{ role: "agent", text: "返信", at: 100 },
			{ role: "user", user: alice, text: "三つ目", at: 101 },
		]);
		expect(history.recent(2).map((entry) => entry.text)).toEqual([
			"返信",
			"三つ目",
		]);
	});

	it("空の文は記録せず、長い文は切り詰める", () => {
		const history = new ThreadHistory(threadDatabase(), () => 1);
		history.record(alice, ["  ", "x".repeat(2500)], " ");

		const [entry, ...rest] = history.recent(10);
		expect(rest).toEqual([]);
		expect(entry?.text).toBe(`${"x".repeat(2000)}…`);
	});
});
