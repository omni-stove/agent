import { describe, expect, it } from "vitest";
import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import { parseSentryIssueUrl, SentryReferenceReader } from "./sentry";
import { ReferenceReadError } from "./types";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };

type Handler = (url: URL) => unknown;

/** A Sentry API that answers each path under `/api/0/` with its handler, and 404 for the others. */
function fakeSentry(
	handlers: Record<string, Handler>,
	token = "sntrys_test",
	locale: Locale = "ja",
) {
	const calls: URL[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push(url);
		expect(url.origin).toBe("https://sentry.io");
		expect(new Headers(init?.headers).get("Authorization")).toBe(
			"Bearer sntrys_test",
		);
		const handler = handlers[url.pathname.replace(/^\/api\/0\//, "")];
		if (handler === undefined) {
			return Response.json(
				{ detail: "The requested resource does not exist" },
				{ status: 404 },
			);
		}
		const body = handler(url);
		return body instanceof Response ? body : Response.json(body);
	}) as typeof fetch;
	return {
		calls,
		reader: new SentryReferenceReader({
			token,
			fetch: fetcher,
			locale: () => locale,
		}),
	};
}

const ISSUE_PATH = "organizations/acme/issues/4321/";

const issue = {
	id: "4321",
	shortId: "WEB-1A",
	title: "TypeError: Cannot read properties of undefined (reading 'total')",
	culprit: "app/cart/summary.tsx in CartSummary",
	permalink: "https://acme.sentry.io/issues/4321/",
	level: "error",
	status: "unresolved",
	count: "128",
	userCount: 37,
	firstSeen: "2026-11-28T03:12:00Z",
	lastSeen: "2026-12-01T09:45:10Z",
	project: { slug: "web" },
};

const latestEvent = {
	eventID: "0123456789abcdef0123456789abcdef",
	platform: "javascript",
	dateCreated: "2026-12-01T09:45:10Z",
	release: { version: "web@2026.12.01" },
	user: {
		id: "42",
		email: "taro@example.com",
		ip_address: "203.0.113.9",
		username: "taro",
	},
	tags: [
		{ key: "browser", value: "Chrome 131" },
		{ key: "environment", value: "production" },
		{ key: "release", value: "web@2026.12.01" },
		{ key: "user", value: "email:taro@example.com" },
		{ key: "user.email", value: "taro@example.com" },
		{ key: "user.ip", value: "203.0.113.9" },
		{ key: "user.username", value: "taro" },
	],
	entries: [
		{
			type: "exception",
			data: {
				values: [
					{
						type: "TypeError",
						value: "Cannot read properties of undefined (reading 'total')",
						mechanism: { type: "onerror", handled: false },
						stacktrace: {
							frames: [
								{
									filename: "node_modules/react-dom/cjs/react-dom.js",
									function: "renderWithHooks",
									lineNo: 1500,
									colNo: 18,
									inApp: false,
								},
								{
									filename: "app/cart/summary.tsx",
									function: "CartSummary",
									lineNo: 12,
									colNo: 30,
									inApp: true,
									context: [
										[11, "  const cart = useCart();"],
										[12, "  return <p>{cart.price.total}</p>;"],
									],
								},
							],
						},
					},
				],
			},
		},
		{
			type: "request",
			data: {
				url: "https://shop.example.com/cart",
				headers: [["Cookie", "session=secret"]],
			},
		},
		{
			type: "breadcrumbs",
			data: { values: [{ message: "taro@example.com signed in" }] },
		},
	],
	contexts: { device: { name: "Taro's iPhone" } },
};

describe("parseSentryIssueUrl", () => {
	it.each([
		["https://acme.sentry.io/issues/4321/", "acme", "4321"],
		["https://acme.sentry.io/issues/4321", "acme", "4321"],
		[
			"https://acme.sentry.io/issues/4321/events/abc/?project=7",
			"acme",
			"4321",
		],
		["https://sentry.io/organizations/acme/issues/4321/", "acme", "4321"],
		[
			"https://sentry.io/organizations/my-org/issues/99/?query=is%3Aunresolved",
			"my-org",
			"99",
		],
	])("%s → %s #%s", (url, org, issueId) => {
		expect(parseSentryIssueUrl(` ${url} `, "ja")).toEqual({ org, issueId });
	});

	it.each([
		"https://acme.sentry.io/issues/",
		"https://acme.sentry.io/issues/WEB-1A/",
		"https://acme.sentry.io/discover/results/",
		"https://sentry.io/organizations/acme/projects/web/",
		"https://sentry.io/issues/4321/",
		"https://a.b.sentry.io/issues/4321/",
		"http://acme.sentry.io/issues/4321/",
		"https://sentry.example.com/organizations/acme/issues/4321/",
		"not a url",
	])("issue を指していなければ断る: %s", (url) => {
		expect(() => parseSentryIssueUrl(url, "ja")).toThrow(ReferenceReadError);
	});
});

describe("SentryReferenceReader.handles", () => {
	const { reader } = fakeSentry({});

	it.each([
		["https://acme.sentry.io/issues/4321/", true],
		["https://sentry.io/organizations/acme/issues/4321/", true],
		["https://acme.sentry.io/discover/results/", true],
		["http://acme.sentry.io/issues/4321/", false],
		["https://notsentry.io/issues/4321/", false],
		["https://docs.google.com/document/d/DOC1", false],
	])("%s → %s", (url, expected) => {
		expect(reader.handles(new URL(url))).toBe(expected);
	});
});

describe("SentryReferenceReader.read", () => {
	it("issue と最新の event を、個人を指すものを除いた Markdown にする", async () => {
		const { reader, calls } = fakeSentry({
			[ISSUE_PATH]: () => issue,
			[`${ISSUE_PATH}events/latest/`]: () => latestEvent,
		});

		const snapshot = await reader.read(
			"https://acme.sentry.io/issues/4321/?project=7",
			alice,
		);

		expect(calls.map((url) => url.pathname)).toEqual([
			`/api/0/${ISSUE_PATH}`,
			`/api/0/${ISSUE_PATH}events/latest/`,
		]);
		expect(snapshot.title).toBe(
			"Sentry WEB-1A: TypeError: Cannot read properties of undefined (reading 'total')",
		);
		expect(snapshot.url).toBe("https://acme.sentry.io/issues/4321/?project=7");
		expect(snapshot.contentType).toBe("text/markdown");
		expect(
			snapshot.body,
		).toBe(`# TypeError: Cannot read properties of undefined (reading 'total')

- リンク: https://acme.sentry.io/issues/4321/
- ID: WEB-1A
- project: web
- level: error
- 状態: unresolved
- 発生箇所: app/cart/summary.tsx in CartSummary
- 件数: 128
- 影響した人数: 37
- 最初の発生: 2026-11-28T03:12:00Z
- 最後の発生: 2026-12-01T09:45:10Z

## 最新の event

- event ID: 0123456789abcdef0123456789abcdef
- 発生時刻: 2026-12-01T09:45:10Z
- platform: javascript
- release: web@2026.12.01
- environment: production

### 例外

#### TypeError

\`\`\`
Cannot read properties of undefined (reading 'total')
\`\`\`

捕まえられずに落ちた例外です。

stack trace（後ろほど新しい呼び出し、\`[app]\` はアプリのコード）:

\`\`\`
node_modules/react-dom/cjs/react-dom.js:1500:18 in renderWithHooks
[app] app/cart/summary.tsx:12:30 in CartSummary
    return <p>{cart.price.total}</p>;
\`\`\`

### tags

- browser: Chrome 131
- environment: production
- release: web@2026.12.01
`);
		const body = snapshot.body as string;
		for (const personal of [
			"taro",
			"203.0.113.9",
			"session=secret",
			"shop.example.com",
			"iPhone",
		]) {
			expect(body).not.toContain(personal);
		}
	});

	it("sentry.io/organizations/<org>/… の形のリンクも読む", async () => {
		const { reader, calls } = fakeSentry({
			[ISSUE_PATH]: () => issue,
			[`${ISSUE_PATH}events/latest/`]: () => latestEvent,
		});

		await reader.read(
			"https://sentry.io/organizations/acme/issues/4321/",
			alice,
		);

		expect(calls[0].pathname).toBe(`/api/0/${ISSUE_PATH}`);
	});

	it("例外が無い event はメッセージを、backtick で閉じられない code block に入れる", async () => {
		const { reader } = fakeSentry({
			[ISSUE_PATH]: () => ({ ...issue, title: "Payment failed" }),
			[`${ISSUE_PATH}events/latest/`]: () => ({
				eventID: "e1",
				message: "Payment failed: ```x```",
				tags: [],
				entries: [],
			}),
		});

		const { body } = await reader.read(
			"https://acme.sentry.io/issues/4321/",
			alice,
		);

		expect(body).toContain(
			"### メッセージ\n\n````\nPayment failed: ```x```\n````\n",
		);
	});

	it("event が残っていなければ issue だけを読む", async () => {
		const { reader } = fakeSentry({ [ISSUE_PATH]: () => issue });

		const { body } = await reader.read(
			"https://acme.sentry.io/issues/4321/",
			alice,
		);

		expect(body).toContain("- 件数: 128\n");
		expect(body).toContain(
			"## 最新の event\n\n最新の event は Sentry に残っていませんでした。\n",
		);
	});

	it.each([
		[404, "この Sentry の issue が見つかりません"],
		[403, "agent の Sentry token ではこの issue を読めません"],
		[401, "Sentry が SENTRY_TOKEN を受け付けませんでした"],
		[429, "Sentry の API の呼び出し回数の上限に達しました"],
		[500, "Sentry から読めませんでした（500: boom）"],
	])("Sentry が %i を返せば理由を返す", async (status, message) => {
		const { reader } = fakeSentry({
			[ISSUE_PATH]: () => Response.json({ detail: "boom" }, { status }),
		});

		const read = reader.read("https://acme.sentry.io/issues/4321/", alice);

		await expect(read).rejects.toThrow(ReferenceReadError);
		await expect(read).rejects.toThrow(message);
	});

	it("最新の event が 404 以外で失敗すれば読めない", async () => {
		const { reader } = fakeSentry({
			[ISSUE_PATH]: () => issue,
			[`${ISSUE_PATH}events/latest/`]: () =>
				new Response("bad gateway", { status: 502 }),
		});

		await expect(
			reader.read("https://acme.sentry.io/issues/4321/", alice),
		).rejects.toThrow("Sentry から読めませんでした（502）");
	});

	it("Sentry に接続できなければ理由を返す", async () => {
		const reader = new SentryReferenceReader({
			token: "sntrys_test",
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
			locale: () => "ja",
		});

		await expect(
			reader.read("https://acme.sentry.io/issues/4321/", alice),
		).rejects.toThrow("Sentry に接続できませんでした");
	});

	it("SENTRY_TOKEN が無ければ呼ばずに断る", async () => {
		const { reader, calls } = fakeSentry({}, "  ");

		await expect(
			reader.read("https://acme.sentry.io/issues/4321/", alice),
		).rejects.toThrow("Sentry はまだ設定されていません");
		expect(calls).toEqual([]);
	});

	it("英語のスレッドでは見出しと理由を英語で書く", async () => {
		const { reader } = fakeSentry(
			{
				[ISSUE_PATH]: () => issue,
				[`${ISSUE_PATH}events/latest/`]: () => latestEvent,
			},
			undefined,
			"en",
		);
		const { reader: expired } = fakeSentry(
			{ [ISSUE_PATH]: () => ({ ...issue, title: " " }) },
			undefined,
			"en",
		);
		const { reader: missing } = fakeSentry({}, undefined, "en");
		const { reader: forbidden } = fakeSentry(
			{
				[ISSUE_PATH]: () =>
					Response.json({ detail: "forbidden" }, { status: 403 }),
			},
			undefined,
			"en",
		);

		const { body } = await reader.read(
			"https://acme.sentry.io/issues/4321/",
			alice,
		);
		const withoutEvent = await expired.read(
			"https://acme.sentry.io/issues/4321/",
			alice,
		);

		expect(body).toContain(`- Link: https://acme.sentry.io/issues/4321/
- ID: WEB-1A
- project: web
- level: error
- Status: unresolved
- Culprit: app/cart/summary.tsx in CartSummary
- Events: 128
- Users affected: 37
- First seen: 2026-11-28T03:12:00Z
- Last seen: 2026-12-01T09:45:10Z

## Latest event

- event ID: 0123456789abcdef0123456789abcdef
- Occurred at: 2026-12-01T09:45:10Z`);
		expect(body).toContain("### Exceptions\n\n#### TypeError\n");
		expect(body).toContain(
			"This exception was not caught and crashed.\n\nStack trace (the newest call last; `[app]` marks the app's code):\n",
		);
		expect(withoutEvent.title).toBe("Sentry WEB-1A: Untitled");
		expect(withoutEvent.body).toContain(
			"## Latest event\n\nSentry no longer has the latest event.\n",
		);
		await expect(
			missing.read("https://acme.sentry.io/issues/4321/", alice),
		).rejects.toThrow(new ReferenceReadError("This Sentry issue wasn't found"));
		await expect(
			forbidden.read("https://acme.sentry.io/issues/4321/", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"agent's Sentry token can't read this issue. Check the token's organization and the team of the issue's project",
			),
		);
		expect(() =>
			parseSentryIssueUrl("https://acme.sentry.io/discover/", "en"),
		).toThrow(
			new ReferenceReadError(
				"Pass the link to a Sentry issue (`https://<org>.sentry.io/issues/<id>/` or `https://sentry.io/organizations/<org>/issues/<id>/`)",
			),
		);
	});
});
