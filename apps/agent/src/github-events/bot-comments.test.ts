import { describe, expect, it } from "vitest";
import { readBotComment } from "./bot-comments";

const RUN = "https://github.com/omni-stove/agent/actions/runs/123";

function read(body: string, onPullRequest = false) {
	return readBotComment({
		body,
		onPullRequest,
		id: 9,
		url: "https://github.com/omni-stove/agent/issues/4#issuecomment-9",
	});
}

describe("readBotComment", () => {
	it("issue-worker の変更なしのコメントから、引用された説明と run を読む", () => {
		const body = [
			"エージェントはコードを変更せずに終了したため、PR は作成していない。",
			"",
			"> 依頼の画面は既にある。",
			"> 足すものが無い",
			"",
			`実行ログ: ${RUN}`,
		].join("\r\n");
		expect(read(body)).toEqual({
			kind: "no_change",
			runId: "123",
			runUrl: RUN,
			message: "依頼の画面は既にある。\n足すものが無い",
		});
	});

	it("実行ログの無いコメントは、コメント自体を run の代わりにする", () => {
		expect(
			read(
				"エージェントはコードを変更せずに終了したため、PR は作成していない。",
			),
		).toEqual({
			kind: "no_change",
			runId: "comment-9",
			runUrl: "https://github.com/omni-stove/agent/issues/4#issuecomment-9",
			message: "",
		});
	});

	it.each([
		["<!-- agent-fix-giveup -->", "fix_gave_up"],
		["<!-- agent-fix-conflict -->", "conflict"],
	] as const)("PR の %s のコメントを %s と読む", (marker, stall) => {
		expect(read(`${marker}\n止めた。\n\n実行ログ: ${RUN}`, true)).toEqual({
			kind: "stalled",
			stall,
			runId: "123",
			runUrl: RUN,
		});
	});

	it("失敗したときの文面、Issue への CI Gate の目印、PR への worker の文面は読まない", () => {
		expect(
			read(
				"エージェントが途中で失敗した (failure) ため、PR は作成していない。",
			),
		).toBeNull();
		expect(read("<!-- agent-fix-giveup -->\n止めた")).toBeNull();
		expect(
			read(
				"エージェントはコードを変更せずに終了したため、PR は作成していない。",
				true,
			),
		).toBeNull();
	});
});
