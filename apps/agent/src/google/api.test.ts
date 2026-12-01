import { describe, expect, it } from "vitest";
import { classifyGoogleFailure, errorReason } from "./api";

describe("errorReason", () => {
	it.each([
		[
			"errors[].reason を最優先する",
			{
				error: {
					status: "PERMISSION_DENIED",
					errors: [{ reason: "insufficientPermissions" }],
					details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
				},
			},
			"insufficientPermissions",
		],
		[
			"errors が無ければ details[].reason",
			{
				error: {
					status: "PERMISSION_DENIED",
					details: [{ reason: "SERVICE_DISABLED" }],
				},
			},
			"SERVICE_DISABLED",
		],
		[
			"reason が無ければ status",
			{ error: { status: "NOT_FOUND" } },
			"NOT_FOUND",
		],
		["error が無ければ undefined", {}, undefined],
		["null なら undefined", null, undefined],
	])("%s", async (_, body, expected) => {
		await expect(
			errorReason(Response.json(body, { status: 403 })),
		).resolves.toBe(expected);
	});

	it("JSON でなければ undefined", async () => {
		await expect(
			errorReason(new Response("<html></html>", { status: 500 })),
		).resolves.toBeUndefined();
	});
});

describe("classifyGoogleFailure", () => {
	it.each([
		[429, undefined, "rateLimited"],
		[403, "rateLimitExceeded", "rateLimited"],
		[403, "userRateLimitExceeded", "rateLimited"],
		[429, "RATE_LIMIT_EXCEEDED", "rateLimited"],
		[403, "exportSizeLimitExceeded", "tooLarge"],
		[403, "accessNotConfigured", "apiDisabled"],
		[403, "SERVICE_DISABLED", "apiDisabled"],
		[401, undefined, "unauthorized"],
		[401, "authError", "unauthorized"],
		[403, "insufficientPermissions", "insufficientScope"],
		[403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientScope"],
		[403, undefined, "forbiddenOrMissing"],
		[403, "insufficientFilePermissions", "forbiddenOrMissing"],
		[404, "notFound", "forbiddenOrMissing"],
		[500, undefined, "other"],
		[400, "badRequest", "other"],
	] as const)("%i %s → %s", (status, reason, expected) => {
		expect(classifyGoogleFailure(status, reason)).toBe(expected);
	});
});
