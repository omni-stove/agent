import { describe, expect, it } from "vitest";
import type { Locale } from "../i18n/locale";
import { SentryApi } from "./api";
import { compareErrorsSinceMerge } from "./regression";

const project = { org: "acme", project: "web" };
const mergedAt = new Date("2026-12-01T00:00:00.000Z");
const now = new Date("2026-12-01T06:00:00.000Z");
const before = "2026-11-30T18:00:00.000Z";

type Handler = (url: URL) => unknown;

/**
 * A Sentry API where `acme/web` is project 7: the error counts are answered by the `start` of the query, and
 * the issues first seen since the merge by `newIssues`. `overrides` replace the handler of a path.
 */
function fakeSentry(options: {
	counts?: Record<string, number>;
	newIssues?: unknown[];
	overrides?: Record<string, Handler>;
	token?: string;
}) {
	const calls: URL[] = [];
	const handlers: Record<string, Handler> = {
		"projects/acme/web/": () => ({ id: "7", slug: "web" }),
		"organizations/acme/events/": (url) => {
			const start = url.searchParams.get("start") ?? "";
			return { data: [{ "count()": options.counts?.[start] }] };
		},
		"organizations/acme/issues/": () => options.newIssues ?? [],
		...options.overrides,
	};
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push(url);
		expect(new Headers(init?.headers).get("Authorization")).toBe(
			"Bearer sntrys_test",
		);
		const handler = handlers[url.pathname.replace(/^\/api\/0\//, "")];
		if (handler === undefined) {
			return Response.json({ detail: "Not found" }, { status: 404 });
		}
		const body = handler(url);
		return body instanceof Response ? body : Response.json(body);
	}) as typeof fetch;
	const api = new SentryApi({
		token: options.token ?? "sntrys_test",
		fetch: fetcher,
	});
	return {
		calls,
		compare: (
			at: { mergedAt: Date; now: Date } = { mergedAt, now },
			locale: Locale = "ja",
		) => compareErrorsSinceMerge({ api }, { project, ...at }, locale),
	};
}

const newIssues = [
	{
		title: "TypeError: Cannot read properties of undefined (reading 'total')",
		permalink: "https://acme.sentry.io/issues/11/",
		shortId: "WEB-B",
		count: "12",
	},
	{
		title: "Error: [checkout] *payment* failed",
		permalink: "https://acme.sentry.io/issues/12/",
		shortId: "WEB-C",
		count: "5",
	},
	{
		title: "RangeError: Invalid time value",
		permalink: "https://acme.sentry.io/issues/13/",
		shortId: "WEB-D",
		count: "1",
	},
	{
		title: "Fourth issue",
		permalink: "https://acme.sentry.io/issues/14/",
		shortId: "WEB-E",
		count: "1",
	},
];

describe("compareErrorsSinceMerge", () => {
	it("エラーが増えたら増えた件数と割合、新しい issue の上位3件を返す", async () => {
		const { compare, calls } = fakeSentry({
			counts: { [mergedAt.toISOString()]: 120, [before]: 80 },
			newIssues,
		});

		expect(await compare()).toBe(
			[
				"Sentry（acme/web）: merge から 6 時間のエラーは 120 件で、直前の同じ長さの期間（80 件）より 40 件増えました（+50%）。",
				"merge 後に初めて出た issue:",
				"- [TypeError: Cannot read properties of undefined (reading 'total')](https://acme.sentry.io/issues/11/)（12 件）",
				"- [Error: \\[checkout\\] \\*payment\\* failed](https://acme.sentry.io/issues/12/)（5 件）",
				"- [RangeError: Invalid time value](https://acme.sentry.io/issues/13/)（1 件）",
			].join("\n"),
		);

		const counts = calls.filter(
			(url) => url.pathname === "/api/0/organizations/acme/events/",
		);
		expect(
			counts.map((url) => [
				url.searchParams.get("start"),
				url.searchParams.get("end"),
			]),
		).toEqual([
			[mergedAt.toISOString(), now.toISOString()],
			[before, mergedAt.toISOString()],
		]);
		for (const url of counts) {
			expect(url.searchParams.get("project")).toBe("7");
			expect(url.searchParams.get("field")).toBe("count()");
			expect(url.searchParams.get("query")).toBe("event.type:error");
		}
		const issues = calls.find(
			(url) => url.pathname === "/api/0/organizations/acme/issues/",
		);
		expect(issues?.searchParams.get("project")).toBe("7");
		expect(issues?.searchParams.get("query")).toBe(
			`issue.category:error firstSeen:>=${mergedAt.toISOString()}`,
		);
		expect(issues?.searchParams.get("sort")).toBe("freq");
		expect(issues?.searchParams.get("limit")).toBe("3");
	});

	it("エラーが減ったら減った件数と割合を返す", async () => {
		const { compare } = fakeSentry({
			counts: { [mergedAt.toISOString()]: 30, [before]: 40 },
		});

		expect(await compare()).toBe(
			"Sentry（acme/web）: merge から 6 時間のエラーは 30 件で、直前の同じ長さの期間（40 件）より 10 件減りました（-25%）。\nmerge 後に初めて出た issue はありません。",
		);
	});

	it("件数が同じならそう返す", async () => {
		const { compare } = fakeSentry({
			counts: { [mergedAt.toISOString()]: 7, [before]: 7 },
		});

		expect(await compare()).toBe(
			"Sentry（acme/web）: merge から 6 時間のエラーは 7 件で、直前の同じ長さの期間（7 件）と同じでした。\nmerge 後に初めて出た issue はありません。",
		);
	});

	it("直前が 0 件なら割合を出さず、新しい issue を返す", async () => {
		const { compare } = fakeSentry({
			counts: { [mergedAt.toISOString()]: 3, [before]: 0 },
			newIssues: [newIssues[2]],
		});

		expect(await compare()).toBe(
			[
				"Sentry（acme/web）: merge から 6 時間のエラーは 3 件で、直前の同じ長さの期間（0 件）より 3 件増えました。",
				"merge 後に初めて出た issue:",
				"- [RangeError: Invalid time value](https://acme.sentry.io/issues/13/)（1 件）",
			].join("\n"),
		);
	});

	it("1日を超える期間は日と時間で書く", async () => {
		const { compare } = fakeSentry({ counts: {} });

		expect(
			await compare({
				mergedAt,
				now: new Date("2026-12-03T05:30:00.000Z"),
			}),
		).toContain("merge から 2 日 5 時間のエラーは 0 件");
	});

	it.each([
		["merge の直後", now, now],
		["59分後", mergedAt, new Date("2026-12-01T00:59:59.999Z")],
		["今より後の merge", now, mergedAt],
	])("1時間に満たなければ Sentry を呼ばない: %s", async (_, at, until) => {
		const { compare, calls } = fakeSentry({});

		expect(await compare({ mergedAt: at, now: until })).toBe(
			"まだ比べられるほど時間がたっていません",
		);
		expect(calls).toEqual([]);
	});

	it("ちょうど1時間なら比べる", async () => {
		const { compare } = fakeSentry({ counts: {} });

		expect(
			await compare({
				mergedAt,
				now: new Date("2026-12-01T01:00:00.000Z"),
			}),
		).toContain("merge から 1 時間のエラーは 0 件");
	});

	it.each([
		[
			"project が無い",
			{ "projects/acme/web/": () => Response.json({}, { status: 404 }) },
			"merge 前後のエラーを比べられませんでした（Sentry に project acme/web が見つかりませんでした）。",
		],
		[
			"token が通らない",
			{
				"organizations/acme/events/": () =>
					Response.json({ detail: "Invalid token" }, { status: 401 }),
			},
			"merge 前後のエラーを比べられませんでした（Sentry が SENTRY_TOKEN を受け付けませんでした）。",
		],
		[
			"上限に達した",
			{
				"organizations/acme/issues/": () =>
					Response.json({ detail: "slow down" }, { status: 429 }),
			},
			"merge 前後のエラーを比べられませんでした（Sentry の API の呼び出し回数の上限に達しました）。",
		],
		[
			"Sentry が落ちている",
			{
				"organizations/acme/events/": () =>
					new Response("<html>bad gateway</html>", { status: 502 }),
			},
			"merge 前後のエラーを比べられませんでした（Sentry から読めませんでした（502））。",
		],
		[
			"件数が読めない",
			{
				"organizations/acme/events/": () => ({
					data: [{ "count()": "many" }],
				}),
			},
			"merge 前後のエラーを比べられませんでした（Sentry の API が応答しませんでした（200））。",
		],
	])(
		"Sentry が失敗したら理由の一文を返す: %s",
		async (_, overrides, message) => {
			const { compare } = fakeSentry({ counts: {}, overrides });

			expect(await compare()).toBe(message);
		},
	);

	it("Sentry に接続できなくても例外を投げない", async () => {
		const api = new SentryApi({
			token: "sntrys_test",
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});

		expect(
			await compareErrorsSinceMerge({ api }, { project, mergedAt, now }, "ja"),
		).toBe(
			"merge 前後のエラーを比べられませんでした（Sentry に接続できませんでした）。",
		);
	});

	it("SENTRY_TOKEN が無ければ呼ばずに理由を返す", async () => {
		const { compare, calls } = fakeSentry({ token: "" });

		expect(await compare()).toBe(
			"merge 前後のエラーを比べられませんでした（Sentry はまだ設定されていません（SENTRY_TOKEN が未設定です））。",
		);
		expect(calls).toEqual([]);
	});
});

describe("英語の compareErrorsSinceMerge", () => {
	it("増えた件数と割合、新しい issue を英語で返す", async () => {
		const { compare } = fakeSentry({
			counts: { [mergedAt.toISOString()]: 120, [before]: 80 },
			newIssues: newIssues.slice(1, 3),
		});

		expect(await compare(undefined, "en")).toBe(
			[
				"Sentry (acme/web): 120 errors in the 6 hours since the merge, 40 more than the 80 in the same length of time just before it (+50%).",
				"Issues first seen after the merge:",
				"- [Error: \\[checkout\\] \\*payment\\* failed](https://acme.sentry.io/issues/12/) (5 events)",
				"- [RangeError: Invalid time value](https://acme.sentry.io/issues/13/) (1 event)",
			].join("\n"),
		);
	});

	it("減ったとき・同じとき・日をまたぐときを英語で書く", async () => {
		const fewer = fakeSentry({
			counts: { [mergedAt.toISOString()]: 1, [before]: 4 },
		});
		expect(await fewer.compare(undefined, "en")).toBe(
			"Sentry (acme/web): 1 error in the 6 hours since the merge, 3 fewer than the 4 in the same length of time just before it (-75%).\nNo issue was first seen after the merge.",
		);

		const same = fakeSentry({
			counts: { [mergedAt.toISOString()]: 7, [before]: 7 },
		});
		expect(await same.compare(undefined, "en")).toBe(
			"Sentry (acme/web): 7 errors in the 6 hours since the merge, the same as the 7 in the same length of time just before it.\nNo issue was first seen after the merge.",
		);

		const long = fakeSentry({ counts: {} });
		expect(
			await long.compare(
				{ mergedAt, now: new Date("2026-12-02T01:00:00.000Z") },
				"en",
			),
		).toContain("0 errors in the 1 day 1 hour since the merge");
	});

	it("比べられないときの理由を英語で返す", async () => {
		const soon = fakeSentry({});
		expect(await soon.compare({ mergedAt, now: mergedAt }, "en")).toBe(
			"Not enough time has passed since the merge to compare",
		);

		const missing = fakeSentry({
			counts: {},
			overrides: {
				"projects/acme/web/": () => Response.json({}, { status: 404 }),
			},
		});
		expect(await missing.compare(undefined, "en")).toBe(
			"Could not compare the errors before and after the merge (Project acme/web was not found in Sentry).",
		);

		const unconfigured = fakeSentry({ token: "" });
		expect(await unconfigured.compare(undefined, "en")).toBe(
			"Could not compare the errors before and after the merge (Sentry is not set up yet (SENTRY_TOKEN is not set)).",
		);
	});
});
