import { SlackAdapter } from "@chat-adapter/slack";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileInputSlackAdapter } from "./slack-file-input";
import {
	silenceBroadcasts,
	withSlackGroupMentions,
} from "./slack-mentions";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("silenceBroadcasts", () => {
	it("チャンネル全体とユーザーグループへのメンションを、鳴らない文字にする", () => {
		expect(
			silenceBroadcasts(
				"<!channel> <!here|here> <!everyone> <!subteam^S01|@dev> <!subteam^S02>",
			),
		).toBe("@​channel @​here @​everyone @​dev @​subteam");
	});

	it("利用者へのメンションとほかの記法はそのまま残す", () => {
		const text = "<@U1> さん、<!date^1700000000^{date}|2023-11-14> です";
		expect(silenceBroadcasts(text)).toBe(text);
	});
});

describe("FileInputSlackAdapter.postMessage", () => {
	it("本文の全員宛てのメンションを鳴らない形にして出し、利用者へのメンションは残す", async () => {
		const posted = vi
			.spyOn(SlackAdapter.prototype, "postMessage")
			.mockResolvedValue({ id: "1", threadId: "slack:C1:1", raw: {} });
		const adapter = new FileInputSlackAdapter(
			{ botToken: "xoxb-test", signingSecret: "secret" },
			{ files: [], with: [] },
		);
		await adapter.postMessage("slack:C1:1", {
			markdown: "<!channel> テスト <@U1>",
		});
		expect(posted).toHaveBeenCalledWith("slack:C1:1", {
			markdown: "@​channel テスト <@U1>",
		});
	});
});

describe("withSlackGroupMentions", () => {
	it("SDK の text で @handle になったユーザーグループのメンションを、Slack が送ったとおりに戻す", () => {
		expect(
			withSlackGroupMentions("@design に金曜までに聞いて", {
				text: "<!subteam^S0DESIGN1|@design> に金曜までに聞いて",
			}),
		).toBe("<!subteam^S0DESIGN1|@design> に金曜までに聞いて");
	});

	it("text に無いメンションは末尾に足し、もう入っているものは重ねない", () => {
		expect(
			withSlackGroupMentions(
				"デザインチームに聞いて <!subteam^S0DEV0001|@dev>",
				{
					text: "<!subteam^S0DESIGN1> と <!subteam^S0DEV0001|@dev> に聞いて",
				},
			),
		).toBe(
			"デザインチームに聞いて <!subteam^S0DEV0001|@dev> <!subteam^S0DESIGN1>",
		);
	});

	it("戻したメンションの中の @handle は、次のメンションで置き換えない", () => {
		expect(
			withSlackGroupMentions("@design と @design", {
				text: "<!subteam^S0DESIGN1|@design> と <!subteam^S0DESIGN2|@design>",
			}),
		).toBe("<!subteam^S0DESIGN1|@design> と <!subteam^S0DESIGN2|@design>");
	});

	it("raw に text が無ければ、そのまま返す", () => {
		expect(withSlackGroupMentions("@design に聞いて", null)).toBe(
			"@design に聞いて",
		);
		expect(withSlackGroupMentions("@design に聞いて", { text: 1 })).toBe(
			"@design に聞いて",
		);
	});
});
