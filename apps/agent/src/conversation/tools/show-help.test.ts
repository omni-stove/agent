import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../tools";
import type { ToolContext } from "../../types";
import type { ConversationToolName } from "../conversation";
import {
	HELP_ENTRIES,
	HELP_LEAD,
	type HelpScope,
	helpText,
	showHelpTool,
} from "./show-help";

const full: HelpScope = {
	user: { registered: true, githubLogin: "alice-gh" },
	channel: { repo: "acme/app" },
	hidden: new Set(),
};

describe("show_help", () => {
	it("入力なしの tool として登録でき、前置きを reply に、ヘルプを投稿に返す", async () => {
		const tool = showHelpTool(full);
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "show_help",
			input_schema: { properties: {}, required: [] },
		});
		await expect(tool.run({}, {} as ToolContext)).resolves.toEqual({
			reply: HELP_LEAD,
			posts: [{ kind: "markdown", text: helpText(full) }],
		});
	});

	it("紐付いた repo と、できること・まだできないことを種類ごとに並べる", () => {
		const text = helpText(full);
		expect(text).toContain("**開発の依頼（acme/app）**");
		expect(text).toMatch(/\*\*資料づくり\*\*\n- /);
		expect(text).toContain("予約ページを埋めて承認カード");
		expect(text).toContain("Google のアカウントとの連携");
		expect(text).toContain("freee のアカウントとの連携");
		expect(text).toContain("**まだできないこと**");
		expect(text).not.toMatch(/^#/m);
	});

	it("tool ごとの項目から行を作り、同じ行の tool はまとめて1行にする", () => {
		const lines = helpText(full).split("\n");
		for (const [name, entry] of Object.entries(HELP_ENTRIES)) {
			if (entry === null) {
				continue;
			}
			if ("line" in entry) {
				expect(lines).toContain(`- ${entry.line}`);
			} else {
				expect(HELP_ENTRIES[entry.sameLineAs], name).toHaveProperty("line");
			}
		}
	});

	it("環境に無い tool の行は、その行の tool がすべて無いときだけ外す", () => {
		const without = (names: ConversationToolName[]) =>
			helpText({ ...full, hidden: new Set(names) });
		const booking: ConversationToolName[] = [
			"search_booking_slots",
			"prepare_booking",
			"submit_booking_code",
			"cancel_booking",
		];
		expect(without(booking)).not.toContain("承認カード");
		expect(without(booking.slice(1))).toContain("承認カード");
		const unlinked = without(["connect_google", "connect_freee"]);
		expect(unlinked).not.toContain("アカウントとの連携");
		expect(unlinked).toContain("楽天トラベル");
	});

	it("未登録の人には登録の理由を、紐付いていないチャンネルでは紐付けの理由を末尾に添える", () => {
		const unregistered = helpText({
			...full,
			user: { registered: false, reason: "登録してください" },
			channel: { repo: null, reason: "紐付けてください" },
		});
		expect(unregistered.endsWith("\n\n登録してください")).toBe(true);
		expect(unregistered).not.toContain("紐付けてください");

		const unbound = helpText({
			...full,
			channel: { repo: null, reason: "紐付けてください" },
		});
		expect(unbound).toContain("**開発の依頼**\n");
		expect(unbound.endsWith("\n\n紐付けてください")).toBe(true);
		expect(helpText(full)).not.toMatch(/ください$/);
	});
});
