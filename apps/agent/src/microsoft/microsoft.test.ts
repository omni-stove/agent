import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatHistoryError } from "../chat-history/types";
import type { LocaleSource } from "../i18n/locale";
import { GraphTokenSource, graphAppConfig } from "./graph-token";
import {
	MeetingTranscriptError,
	meetingChatId,
	TeamsMeetingTranscripts,
	transcriptPosts,
} from "./meeting-transcripts";
import { meetingTranscriptWords } from "./messages";
import { mergeSpeakerRuns, parseVtt } from "./vtt";

const ja: LocaleSource = () => "ja";
const en: LocaleSource = () => "en";

const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "99999999-8888-7777-6666-555555555555";
const config = { appId: "app-id", appPassword: "secret", tenantId: TENANT };
const TOKEN_URL = `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`;
const GRAPH = "https://graph.microsoft.com/v1.0";
const CHAT_ID = "19:meeting_NjA0ZDQ3@thread.v2";
const ORGANIZER = "aaaaaaaa-0000-0000-0000-000000000001";
const MEETING_ID = "MSo1N2Y5ZGFjYy03MWJmLTQ3NDMtYjQxMy01M2EdFGkdRWHJlQ";
const JOIN_URL =
	"https://teams.microsoft.com/l/meetup-join/19%3ameeting_NjA0ZDQ3%40thread.v2/0?context=%7b%22Tid%22%7d";
const MEETING_PATH = `${GRAPH}/users/${ORGANIZER}/onlineMeetings/${MEETING_ID}`;

function threadIdOf(conversationId: string): string {
	const part = (value: string) =>
		Buffer.from(value, "utf8").toString("base64url");
	return `teams:${part(conversationId)}:${part("https://smba.trafficmanager.net/jp/")}`;
}

const THREAD_ID = threadIdOf(CHAT_ID);

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

const graphError = (status: number, code: string, message = code) =>
	json({ error: { code, message } }, status);

interface Call {
	url: string;
	method: string;
	accept: string | null;
	authorization: string | null;
	body: string;
}

/**
 * A fake Entra ID and Graph: each request goes to the route whose key (`METHOD url`, or a url prefix ending in
 * `*`) matches first, and is recorded.
 */
function fakeFetch(routes: Record<string, (call: Call) => Response>) {
	const calls: Call[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		const call: Call = {
			url: String(input),
			method: init?.method ?? "GET",
			accept: headers.get("Accept"),
			authorization: headers.get("Authorization"),
			body: init?.body === undefined ? "" : String(init.body),
		};
		calls.push(call);
		const key = Object.keys(routes).find((route) => {
			const [method, url] = route.split(" ");
			return (
				method === call.method &&
				(url.endsWith("*")
					? call.url.startsWith(url.slice(0, -1))
					: call.url === url)
			);
		});
		if (key === undefined) {
			throw new Error(`unexpected ${call.method} ${call.url}`);
		}
		return routes[key](call);
	}) as typeof fetch;
	return { fetcher, calls };
}

const VTT = `WEBVTT

0f2b3c/12-0
00:00:01.500 --> 00:00:04.000
<v 佐藤 花子>議題は3つです。</v>

0f2b3c/13-0
00:00:04.200 --> 00:00:06.000
<v 佐藤 花子>まず予算から。</v>

0f2b3c/14-0
00:01:02.000 --> 00:01:05.000
<v Bob Smith>Budget is approved.</v>
`;

const tokenRoute = () =>
	json({ token_type: "Bearer", expires_in: 3599, access_token: "graph-token" });

function meetingRoutes(
	overrides: Record<string, (call: Call) => Response> = {},
): Record<string, (call: Call) => Response> {
	return {
		[`POST ${TOKEN_URL}`]: tokenRoute,
		[`GET ${GRAPH}/chats/${encodeURIComponent(CHAT_ID)}`]: () =>
			json({
				id: CHAT_ID,
				chatType: "meeting",
				tenantId: TENANT,
				onlineMeetingInfo: {
					joinWebUrl: JOIN_URL,
					organizer: { id: ORGANIZER, tenantId: TENANT },
				},
			}),
		[`GET ${GRAPH}/users/${ORGANIZER}/onlineMeetings?*`]: () =>
			json({ value: [{ id: MEETING_ID, joinWebUrl: JOIN_URL }] }),
		[`GET ${MEETING_PATH}/transcripts`]: () =>
			json({
				value: [
					{ id: "old", createdDateTime: "2026-12-01T01:00:00Z" },
					{ id: "new", createdDateTime: "2026-12-10T01:00:00Z" },
				],
			}),
		[`GET ${MEETING_PATH}/transcripts/new/content`]: () => new Response(VTT),
		[`GET ${MEETING_PATH}/transcripts/old/content`]: () =>
			new Response(
				"WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Bob Smith>Hi</v>\n",
			),
		...overrides,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("graphAppConfig", () => {
	it("Bot の Entra app の3つの secret がそろったときだけ返す", () => {
		expect(
			graphAppConfig({
				TEAMS_APP_ID: " app-id ",
				TEAMS_APP_PASSWORD: "secret",
				TEAMS_APP_TENANT_ID: ` ${TENANT} `,
			}),
		).toEqual(config);
		expect(
			graphAppConfig({ TEAMS_APP_ID: "app-id", TEAMS_APP_PASSWORD: "secret" }),
		).toBeNull();
		expect(
			graphAppConfig({
				TEAMS_APP_ID: "app-id",
				TEAMS_APP_PASSWORD: " ",
				TEAMS_APP_TENANT_ID: TENANT,
			}),
		).toBeNull();
	});
});

describe("GraphTokenSource", () => {
	it("テナントのトークンエンドポイントに client credentials を送り、期限までは使い回す", async () => {
		let now = 1_000_000;
		let issued = 0;
		const { fetcher, calls } = fakeFetch({
			[`POST ${TOKEN_URL}`]: () => {
				issued++;
				return json({ expires_in: 3600, access_token: `token-${issued}` });
			},
		});
		const tokens = new GraphTokenSource(config, {
			fetch: fetcher,
			now: () => now,
		});

		expect(await tokens.token()).toBe("token-1");
		const form = new URLSearchParams(calls[0].body);
		expect(Object.fromEntries(form)).toEqual({
			grant_type: "client_credentials",
			client_id: "app-id",
			client_secret: "secret",
			scope: "https://graph.microsoft.com/.default",
		});

		now += 50 * 60 * 1000;
		expect(await tokens.token()).toBe("token-1");
		expect(calls).toHaveLength(1);

		// Renewed before the hour is up, so that a request does not set out with a token about to expire.
		now += 6 * 60 * 1000;
		expect(await tokens.token()).toBe("token-2");
		expect(calls).toHaveLength(2);
	});

	it("同時に頼まれても、トークンエンドポイントには1回だけ聞く", async () => {
		const { fetcher, calls } = fakeFetch({ [`POST ${TOKEN_URL}`]: tokenRoute });
		const tokens = new GraphTokenSource(config, { fetch: fetcher });
		const got = await Promise.all([tokens.token(), tokens.token()]);
		expect(got).toEqual(["graph-token", "graph-token"]);
		expect(calls).toHaveLength(1);
	});

	it("invalidate すると次は取り直す", async () => {
		const { fetcher, calls } = fakeFetch({ [`POST ${TOKEN_URL}`]: tokenRoute });
		const tokens = new GraphTokenSource(config, { fetch: fetcher });
		await tokens.token();
		tokens.invalidate();
		await tokens.token();
		expect(calls).toHaveLength(2);
	});

	it("資格情報を断られたら rejected、Entra ID が落ちていたら unavailable で失敗し、失敗は覚えない", async () => {
		let answer = json(
			{
				error: "invalid_client",
				error_description:
					"AADSTS7000215: Invalid client secret provided.\nTrace ID: x",
			},
			401,
		);
		const { fetcher } = fakeFetch({ [`POST ${TOKEN_URL}`]: () => answer });
		const tokens = new GraphTokenSource(config, { fetch: fetcher });
		await expect(tokens.token()).rejects.toMatchObject({
			kind: "rejected",
			message: expect.stringContaining("AADSTS7000215"),
		});
		answer = new Response("busy", { status: 503 });
		await expect(tokens.token()).rejects.toMatchObject({ kind: "unavailable" });
		answer = tokenRoute();
		expect(await tokens.token()).toBe("graph-token");
	});

	it("成功でも access_token が無ければ malformed で失敗する", async () => {
		const { fetcher } = fakeFetch({
			[`POST ${TOKEN_URL}`]: () => json({ expires_in: 3600 }),
		});
		const tokens = new GraphTokenSource(config, { fetch: fetcher });
		await expect(tokens.token()).rejects.toMatchObject({ kind: "malformed" });
	});
});

describe("parseVtt", () => {
	it("話者・本文・開始時刻の列にし、同じ話者が続く cue はまとめる", () => {
		expect(parseVtt(VTT)).toEqual([
			{
				speaker: "佐藤 花子",
				text: "議題は3つです。 まず予算から。",
				startMs: 1500,
			},
			{ speaker: "Bob Smith", text: "Budget is approved.", startMs: 62_000 },
		]);
	});

	it("CRLF・BOM・NOTE・タグ・文字参照・1つの cue の複数の話者を扱う", () => {
		const vtt = [
			"﻿WEBVTT",
			"",
			"NOTE 会議の文字起こし",
			"",
			"01:02.000 --> 01:03.000 align:start",
			"<v.loud Alice>Tom &amp; Jerry <i>said</i></v>",
			"<v Bob>Hi &lt;3&#x21;</v>",
			"",
			"1:00:00.000 --> 1:00:01.000",
			"",
			"1:00:01.000 --> 1:00:02.000",
			"字幕だけ",
		].join("\r\n");
		expect(parseVtt(vtt)).toEqual([
			{ speaker: "Alice", text: "Tom & Jerry said", startMs: 62_000 },
			{ speaker: "Bob", text: "Hi <3!", startMs: 62_000 },
			{ speaker: null, text: "字幕だけ", startMs: 3_601_000 },
		]);
	});

	it("時刻の無いテキストは、話者も時刻も無い1つの cue にする", () => {
		expect(parseVtt("議題は3つです。\nまず予算から。")).toEqual([
			{ speaker: null, text: "議題は3つです。 まず予算から。", startMs: null },
		]);
		expect(parseVtt("WEBVTT\n\n")).toEqual([]);
	});

	it("mergeSpeakerRuns は話者が替わるところで区切り、元の cue を変えない", () => {
		const cues = [
			{ speaker: "A", text: "1", startMs: 0 },
			{ speaker: "B", text: "2", startMs: 1 },
			{ speaker: "A", text: "3", startMs: 2 },
			{ speaker: "A", text: "4", startMs: 3 },
		];
		expect(mergeSpeakerRuns(cues)).toEqual([
			{ speaker: "A", text: "1", startMs: 0 },
			{ speaker: "B", text: "2", startMs: 1 },
			{ speaker: "A", text: "3 4", startMs: 2 },
		]);
		expect(cues[2].text).toBe("3");
	});
});

describe("meetingChatId", () => {
	it("Teams の会議チャットのスレッド ID からだけ chat ID を取り出す", () => {
		expect(meetingChatId(THREAD_ID)).toBe(CHAT_ID);
		expect(
			meetingChatId(threadIdOf(`${CHAT_ID};messageid=1795000000000`)),
		).toBe(CHAT_ID);
		expect(
			meetingChatId(threadIdOf("19:abc@thread.tacv2;messageid=1795000000000")),
		).toBeNull();
		expect(meetingChatId(threadIdOf("19:group123@thread.v2"))).toBeNull();
		expect(meetingChatId("slack:C0DEV:1795000000.000100")).toBeNull();
	});
});

describe("TeamsMeetingTranscripts", () => {
	function reader(
		routes: Record<string, (call: Call) => Response>,
		locale: LocaleSource = ja,
	) {
		const fake = fakeFetch(routes);
		return {
			...fake,
			reader: new TeamsMeetingTranscripts({
				config,
				fetch: fake.fetcher,
				locale,
			}),
		};
	}

	async function failure(
		promise: Promise<unknown>,
	): Promise<MeetingTranscriptError> {
		const error = await promise.then(
			() => {
				throw new Error("expected a failure");
			},
			(error: unknown) => error,
		);
		expect(error).toBeInstanceOf(MeetingTranscriptError);
		expect(error).toBeInstanceOf(ChatHistoryError);
		return error as MeetingTranscriptError;
	}

	it("会議チャットから会議を特定し、文字起こしを新しい順に話者・本文・時刻で返す", async () => {
		const { reader: transcripts, calls } = reader(meetingRoutes());

		const got = await transcripts.readTranscripts(THREAD_ID);

		expect(got).toEqual([
			{
				id: "new",
				createdAt: "2026-12-10T01:00:00Z",
				speakersShown: true,
				entries: [
					{
						speaker: "佐藤 花子",
						text: "議題は3つです。 まず予算から。",
						offsetMs: 1500,
						startedAt: "2026-12-10T01:00:01.500Z",
					},
					{
						speaker: "Bob Smith",
						text: "Budget is approved.",
						offsetMs: 62_000,
						startedAt: "2026-12-10T01:01:02.000Z",
					},
				],
			},
			{
				id: "old",
				createdAt: "2026-12-01T01:00:00Z",
				speakersShown: true,
				entries: [
					{
						speaker: "Bob Smith",
						text: "Hi",
						offsetMs: 0,
						startedAt: "2026-12-01T01:00:00.000Z",
					},
				],
			},
		]);
		const lookup = calls.find((call) => call.url.includes("$filter="));
		expect(new URL(lookup?.url ?? "").searchParams.get("$filter")).toBe(
			`JoinWebUrl eq '${JOIN_URL}'`,
		);
		const content = calls.find((call) => call.url.endsWith("/new/content"));
		expect(content?.accept).toBe("text/vtt");
		const graphCalls = calls.filter((call) => call.url.startsWith(GRAPH));
		expect(
			graphCalls.every((call) => call.authorization === "Bearer graph-token"),
		).toBe(true);
		expect(calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(1);
	});

	it("maxTranscripts までしか読まず、ThreadPost に写せる", async () => {
		const { reader: transcripts, calls } = reader(meetingRoutes());

		const [latest, ...rest] = await transcripts.readTranscripts(THREAD_ID, {
			maxTranscripts: 1,
		});

		expect(rest).toEqual([]);
		expect(calls.some((call) => call.url.endsWith("/old/content"))).toBe(false);
		expect(transcriptPosts(latest)).toEqual([
			{
				authorId: null,
				authorName: "佐藤 花子",
				text: "議題は3つです。 まず予算から。",
				postedAt: "2026-12-10T01:00:01.500Z",
			},
			{
				authorId: null,
				authorName: "Bob Smith",
				text: "Budget is approved.",
				postedAt: "2026-12-10T01:01:02.000Z",
			},
		]);
	});

	it("一覧の次のページも読み、Graph の外の nextLink には行かない", async () => {
		const { reader: transcripts, calls } = reader(
			meetingRoutes({
				[`GET ${MEETING_PATH}/transcripts`]: () =>
					json({
						value: [{ id: "old", createdDateTime: "2026-12-01T01:00:00Z" }],
						"@odata.nextLink": `${MEETING_PATH}/transcripts?$skiptoken=2`,
					}),
				[`GET ${MEETING_PATH}/transcripts?$skiptoken=2`]: () =>
					json({
						value: [{ id: "new", createdDateTime: "2026-12-10T01:00:00Z" }],
						"@odata.nextLink": "https://evil.example/next",
					}),
			}),
		);

		const got = await transcripts.readTranscripts(THREAD_ID);

		expect(got.map((transcript) => transcript.id)).toEqual(["new", "old"]);
		expect(calls.some((call) => call.url.startsWith("https://evil"))).toBe(
			false,
		);
	});

	it("中身がまだ無い文字起こしは飛ばして次を読む", async () => {
		const { reader: transcripts } = reader(
			meetingRoutes({
				[`GET ${MEETING_PATH}/transcripts/new/content`]: () =>
					new Response("WEBVTT\n\n"),
			}),
		);
		const got = await transcripts.readTranscripts(THREAD_ID);
		expect(got.map((transcript) => transcript.id)).toEqual(["old"]);
	});

	it("Graph が 401 を返したらトークンを取り直して1回だけやり直す", async () => {
		let chatCalls = 0;
		let tokens = 0;
		const routes = meetingRoutes();
		const chatKey = `GET ${GRAPH}/chats/${encodeURIComponent(CHAT_ID)}`;
		const chat = routes[chatKey];
		const { reader: transcripts, calls } = reader({
			...routes,
			[`POST ${TOKEN_URL}`]: () => {
				tokens++;
				return json({ expires_in: 3600, access_token: `token-${tokens}` });
			},
			[chatKey]: (call) => {
				chatCalls++;
				return call.authorization === "Bearer token-1"
					? graphError(401, "InvalidAuthenticationToken")
					: chat(call);
			},
		});

		await transcripts.readTranscripts(THREAD_ID, { maxTranscripts: 1 });

		expect(chatCalls).toBe(2);
		expect(calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(2);
	});

	it("会議チャットでないスレッドは Graph を呼ばずに断る", async () => {
		const { reader: transcripts, calls } = reader(meetingRoutes());
		const error = await failure(
			transcripts.readTranscripts(threadIdOf("19:group123@thread.v2")),
		);
		expect(error.kind).toBe("notMeetingChat");
		expect(error.message).toBe(meetingTranscriptWords("ja").notMeetingChat);
		expect(calls).toEqual([]);
	});

	it("Graph のチャットに会議の情報が無ければ会議チャットでないと断る", async () => {
		const { reader: transcripts } = reader(
			meetingRoutes({
				[`GET ${GRAPH}/chats/${encodeURIComponent(CHAT_ID)}`]: () =>
					json({ id: CHAT_ID, chatType: "group", tenantId: TENANT }),
			}),
		);
		const error = await failure(transcripts.readTranscripts(THREAD_ID));
		expect(error.kind).toBe("notMeetingChat");
	});

	it("他のテナントの会議は読まない", async () => {
		const { reader: transcripts, calls } = reader(
			meetingRoutes({
				[`GET ${GRAPH}/chats/${encodeURIComponent(CHAT_ID)}`]: () =>
					json({
						id: CHAT_ID,
						chatType: "meeting",
						tenantId: TENANT,
						onlineMeetingInfo: {
							joinWebUrl: JOIN_URL,
							organizer: { id: ORGANIZER, tenantId: OTHER_TENANT },
						},
					}),
			}),
			en,
		);
		const error = await failure(transcripts.readTranscripts(THREAD_ID));
		expect(error.kind).toBe("otherTenant");
		expect(error.message).toBe(meetingTranscriptWords("en").otherTenant);
		expect(calls.some((call) => call.url.includes("onlineMeetings"))).toBe(
			false,
		);
	});

	it("会議が見つからない、文字起こしが無いときはそれぞれの理由を返す", async () => {
		const notFound = reader(
			meetingRoutes({
				[`GET ${GRAPH}/users/${ORGANIZER}/onlineMeetings?*`]: () =>
					json({ value: [] }),
			}),
		);
		expect(
			(await failure(notFound.reader.readTranscripts(THREAD_ID))).kind,
		).toBe("meetingNotFound");

		const empty = reader(
			meetingRoutes({
				[`GET ${MEETING_PATH}/transcripts`]: () => json({ value: [] }),
			}),
		);
		const error = await failure(empty.reader.readTranscripts(THREAD_ID));
		expect(error.kind).toBe("noTranscript");
		expect(error.message).toBe(meetingTranscriptWords("ja").noTranscript);
	});

	it("403 GraphAccessToTranscriptsDisabled はテナントの設定でオフという理由にする", async () => {
		const { reader: transcripts } = reader(
			meetingRoutes({
				[`GET ${MEETING_PATH}/transcripts`]: () =>
					graphError(
						403,
						"Forbidden",
						"GraphAccessToTranscriptsDisabled: Graph access to transcripts is disabled",
					),
			}),
		);
		const error = await failure(transcripts.readTranscripts(THREAD_ID));
		expect(error.kind).toBe("transcriptsDisabled");
		expect(error.message).toBe(
			meetingTranscriptWords("ja").transcriptsDisabled,
		);
	});

	it("403 SpeakerAttributionNotAllowed なら話者なしの形式で読み直し、次の文字起こしも話者なしで読む", async () => {
		const withoutSpeakers =
			"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n議題は3つです。\n";
		const { reader: transcripts, calls } = reader(
			meetingRoutes({
				[`GET ${MEETING_PATH}/transcripts/new/content`]: (call) =>
					call.accept === "text/vtt"
						? graphError(403, "SpeakerAttributionNotAllowed")
						: new Response(withoutSpeakers),
				[`GET ${MEETING_PATH}/transcripts/old/content`]: (call) =>
					call.accept === "text/vtt"
						? graphError(403, "SpeakerAttributionNotAllowed")
						: new Response(withoutSpeakers),
			}),
		);

		const got = await transcripts.readTranscripts(THREAD_ID);

		expect(got.map((transcript) => transcript.speakersShown)).toEqual([
			false,
			false,
		]);
		expect(got[0].entries).toEqual([
			{
				speaker: null,
				text: "議題は3つです。",
				offsetMs: 1000,
				startedAt: "2026-12-10T01:00:01.000Z",
			},
		]);
		expect(
			calls
				.filter((call) => call.url.endsWith("/content"))
				.map((call) => [call.url.split("/").at(-2), call.accept]),
		).toEqual([
			["new", "text/vtt"],
			["new", "application/vnd.microsoft.graph.transcript+text"],
			["old", "application/vnd.microsoft.graph.transcript+text"],
		]);
	});

	it("ほかの 403 は権限が無いという理由にする", async () => {
		const { reader: transcripts } = reader(
			meetingRoutes({
				[`GET ${GRAPH}/users/${ORGANIZER}/onlineMeetings?*`]: () =>
					graphError(403, "Forbidden", "Application does not have permission"),
			}),
		);
		const error = await failure(transcripts.readTranscripts(THREAD_ID));
		expect(error.kind).toBe("forbidden");
		expect(error.message).toBe(meetingTranscriptWords("ja").forbidden);
	});

	it("Bot がいない会議チャットは見つからないという理由にする", async () => {
		const { reader: transcripts } = reader(
			meetingRoutes({
				[`GET ${GRAPH}/chats/${encodeURIComponent(CHAT_ID)}`]: () =>
					graphError(404, "NotFound"),
			}),
		);
		expect((await failure(transcripts.readTranscripts(THREAD_ID))).kind).toBe(
			"chatNotFound",
		);
	});

	it("資格情報を断られた、Graph が落ちている、呼び出し回数の上限のときはそれぞれの理由を返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const rejected = reader(
			meetingRoutes({
				[`POST ${TOKEN_URL}`]: () => json({ error: "invalid_client" }, 401),
			}),
		);
		expect(
			(await failure(rejected.reader.readTranscripts(THREAD_ID))).kind,
		).toBe("credentialsRejected");

		const down = reader(
			meetingRoutes({
				[`GET ${GRAPH}/chats/${encodeURIComponent(CHAT_ID)}`]: () =>
					new Response("", { status: 503 }),
			}),
		);
		expect((await failure(down.reader.readTranscripts(THREAD_ID))).kind).toBe(
			"unreachable",
		);

		const limited = reader(
			meetingRoutes({
				[`GET ${MEETING_PATH}/transcripts`]: () =>
					graphError(429, "TooManyRequests"),
			}),
		);
		expect(
			(await failure(limited.reader.readTranscripts(THREAD_ID))).kind,
		).toBe("rateLimited");
	});
	describe("readMeeting", () => {
		const INSIGHTS = `${GRAPH}/copilot/users/${ORGANIZER}/onlineMeetings/${MEETING_ID}/aiInsights`;
		const insight = (id: string, createdDateTime: string) => ({
			id,
			callId: "call",
			contentCorrelationId: "correlation",
			createdDateTime,
			endDateTime: createdDateTime,
			meetingNotes: [
				{
					title: `メモ ${id}`,
					text: "見積もりは金曜に出す",
					subpoints: [
						{ title: "担当", text: "Bob" },
						{ title: "", text: "" },
					],
				},
			],
			actionItems: [
				{ title: "見積もり", text: "金曜までに出す", ownerDisplayName: "Bob" },
				{ title: "議事録", text: "共有する", ownerDisplayName: "" },
			],
			viewpoint: { mentionEvents: [] },
		});

		it("文字起こしと、いちばん新しい文字起こしと同じ会議の Copilot のメモを読む", async () => {
			const { reader: transcripts, calls } = reader(
				meetingRoutes({
					[`GET ${INSIGHTS}`]: () =>
						json({
							value: [
								{ id: "last-week", createdDateTime: "2026-12-03T01:00:00Z" },
								{ id: "today", createdDateTime: "2026-12-10T00:58:00Z" },
							],
						}),
					[`GET ${INSIGHTS}/today`]: () =>
						json(insight("today", "2026-12-10T00:58:00Z")),
				}),
			);

			const got = await transcripts.readMeeting(THREAD_ID, {
				maxTranscripts: 1,
			});

			expect(got.transcripts.map((transcript) => transcript.id)).toEqual([
				"new",
			]);
			expect(got.copilotNotes).toEqual([
				{
					id: "today",
					createdAt: "2026-12-10T00:58:00Z",
					notes: [
						{
							title: "メモ today",
							text: "見積もりは金曜に出す",
							subpoints: [{ title: "担当", text: "Bob" }],
						},
					],
					actionItems: [
						{ title: "見積もり", text: "金曜までに出す", owner: "Bob" },
						{ title: "議事録", text: "共有する", owner: null },
					],
				},
			]);
			expect(calls.some((call) => call.url === `${INSIGHTS}/last-week`)).toBe(
				false,
			);
		});

		it("Copilot のメモが読めなければ、文字起こしだけを返す", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { reader: transcripts } = reader(
				meetingRoutes({
					[`GET ${INSIGHTS}`]: () =>
						graphError(403, "Forbidden", "Application access policy not found"),
				}),
			);

			const got = await transcripts.readMeeting(THREAD_ID, {
				maxTranscripts: 1,
			});

			expect(got.transcripts).toHaveLength(1);
			expect(got.copilotNotes).toEqual([]);
		});

		it("Copilot がまだ今回の会議のメモを書いていなければ、前回のメモを使わない", async () => {
			const { reader: transcripts } = reader(
				meetingRoutes({
					[`GET ${INSIGHTS}`]: () =>
						json({
							value: [
								{ id: "last-week", createdDateTime: "2026-12-03T01:00:00Z" },
							],
						}),
				}),
			);

			const got = await transcripts.readMeeting(THREAD_ID, {
				maxTranscripts: 1,
			});

			expect(got.copilotNotes).toEqual([]);
		});
	});
});
