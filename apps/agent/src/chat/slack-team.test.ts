import { describe, expect, it, vi } from "vitest";
import { botTeamId, slackRequestTeam } from "./slack-team";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("slackRequestTeam", () => {
	it("Events API の team_id を読む", () => {
		expect(
			slackRequestTeam(
				bytes(JSON.stringify({ type: "event_callback", team_id: "T1" })),
				"application/json",
			),
		).toEqual({ kind: "team", teamId: "T1" });
	});

	it("url_verification はワークスペースを問わない", () => {
		expect(
			slackRequestTeam(
				bytes(JSON.stringify({ type: "url_verification", challenge: "x" })),
				"application/json; charset=utf-8",
			),
		).toEqual({ kind: "verification" });
	});

	it("Interactivity の payload の team.id とスラッシュコマンドの team_id を読む", () => {
		const form = "application/x-www-form-urlencoded";
		expect(
			slackRequestTeam(
				bytes(
					new URLSearchParams({
						payload: JSON.stringify({ team: { id: "T2" } }),
					}).toString(),
				),
				form,
			),
		).toEqual({ kind: "team", teamId: "T2" });
		expect(
			slackRequestTeam(
				bytes(new URLSearchParams({ team_id: "T3" }).toString()),
				form,
			),
		).toEqual({ kind: "team", teamId: "T3" });
	});

	it("読めない本文やワークスペースの無い本文は unknown", () => {
		expect(slackRequestTeam(bytes("not json"), "application/json")).toEqual({
			kind: "unknown",
		});
		expect(slackRequestTeam(bytes("{}"), "application/json")).toEqual({
			kind: "unknown",
		});
	});
});

describe("botTeamId", () => {
	it("auth.test の team_id を返し、同じトークンでは Slack を呼び直さない", async () => {
		const fetcher = vi.fn(
			async () => new Response(JSON.stringify({ ok: true, team_id: "T9" })),
		);
		expect(await botTeamId("xoxb-cached", fetcher)).toBe("T9");
		expect(await botTeamId("xoxb-cached", fetcher)).toBe("T9");
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("断られたら投げ、失敗は覚えずに次で聞き直す", async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ ok: false, error: "invalid_auth" })),
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ ok: true, team_id: "T8" })),
			);
		await expect(botTeamId("xoxb-retry", fetcher)).rejects.toThrow(
			"invalid_auth",
		);
		expect(await botTeamId("xoxb-retry", fetcher)).toBe("T8");
	});
});
