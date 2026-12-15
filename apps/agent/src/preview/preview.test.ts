import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SqlRun } from "../agents/thread-schema";
import { fakeD1 } from "../d1.test-helper";
import { threadDatabase } from "../questions/thread.test-helper";
import type { PreviewLogin, RepoName } from "../types";
import { readPreviewDeployment } from "./deployment";
import { D1PreviewLogins } from "./logins";
import { capturePreview, previewPost } from "./post";
import {
	MAX_PREVIEW_SHOTS,
	type PreviewBrowser,
	type PreviewBucket,
	type PreviewPage,
	shootPreview,
} from "./shoot";
import { PreviewStore, type PreviewTarget } from "./store";

const REPO = "omni-stove/agent";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NEXT_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const PREVIEW = "https://pr-110.preview.example.com/";
const PR_URL = "https://github.com/omni-stove/agent/pull/110";
const PASSWORD = "s3cr3t pass/word&";

/**
 * A browser over a fake site: every URL opens and gives a PNG of its own URL, unless `fail` names it (the error
 * then quotes `failWith`) or `redirect` sends it elsewhere. Records what was opened, typed and pressed.
 */
function fakeBrowser(
	options: {
		fail?: string[];
		failWith?: string;
		redirect?: Record<string, string>;
		launchFails?: boolean;
	} = {},
) {
	const opened: string[] = [];
	const typed: { selector: string; value: string }[] = [];
	const submitted: string[] = [];
	let launches = 0;
	let open = 0;
	const launch = async (): Promise<PreviewBrowser> => {
		launches++;
		if (options.launchFails) {
			throw new Error("Browser Rendering: too many sessions");
		}
		open++;
		return {
			async newPage(): Promise<PreviewPage> {
				let current = "about:blank";
				return {
					async open(url) {
						opened.push(url);
						if (options.fail?.includes(url)) {
							throw new Error(
								`net::ERR_FAILED at ${url} ${options.failWith ?? ""}`,
							);
						}
						current = options.redirect?.[url] ?? url;
						return current;
					},
					async fill(selector, value) {
						typed.push({ selector, value });
					},
					async submit(selector) {
						submitted.push(selector);
					},
					async screenshot() {
						return new TextEncoder().encode(`png of ${current}`);
					},
					async close() {},
				};
			},
			async close() {
				open--;
			},
		};
	};
	return {
		launch,
		opened,
		typed,
		submitted,
		launches: () => launches,
		openSessions: () => open,
	};
}

function fakeBucket(failKeys: string[] = []) {
	const objects = new Map<string, { text: string; contentType?: string }>();
	const bucket: PreviewBucket = {
		async put(key, value, options) {
			if (failKeys.includes(key)) {
				throw new Error("R2: internal error");
			}
			objects.set(key, {
				text: new TextDecoder().decode(value),
				contentType: options.httpMetadata.contentType,
			});
			return null;
		},
	};
	return { bucket, objects };
}

function target(paths: string[], sha = SHA): PreviewTarget {
	return {
		repo: REPO,
		prNumber: 110,
		sha,
		environmentUrl: PREVIEW,
		paths,
	};
}

function key(n: number, sha = SHA): string {
	return `previews/${REPO}/110/${sha}/${n}.png`;
}

const LOGIN: PreviewLogin = {
	loginPath: "/login",
	fields: { "#email": "preview@example.com", "#password": PASSWORD },
	submit: "button[type=submit]",
	host: "*.preview.example.com",
};
const LOGIN_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

/** A store over a fresh D1 holding `login` for `Omni-Stove/Agent`, written under `PREVIEW_LOGIN_KEY` `key`. */
async function loginStore(key = LOGIN_KEY, login = LOGIN) {
	const { db } = fakeD1();
	await new D1PreviewLogins({ db, secret: key }).save(
		"Omni-Stove/Agent",
		login,
		"alice-gh",
	);
	return new D1PreviewLogins({ db, secret: LOGIN_KEY });
}

/** {@link loginStore}'s lookup, as `shootPreview` takes it. */
async function logins(key?: string, login?: PreviewLogin) {
	const store = await loginStore(key, login);
	return (repo: RepoName) => store.find(repo);
}

let logged: string[];

beforeEach(() => {
	logged = [];
	for (const level of ["log", "info", "warn", "error", "debug"] as const) {
		vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
			logged.push(
				args
					.map((arg) =>
						arg instanceof Error
							? `${arg.message}\n${arg.stack}`
							: typeof arg === "string"
								? arg
								: JSON.stringify(arg),
					)
					.join(" "),
			);
		});
	}
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("readPreviewDeployment", () => {
	function payload(
		overrides: {
			state?: string;
			url?: unknown;
			environment?: string;
			production?: boolean;
			sha?: string;
		} = {},
	) {
		return {
			action: "created",
			deployment_status: {
				state: overrides.state ?? "success",
				environment: overrides.environment ?? "Preview",
				environment_url: "url" in overrides ? overrides.url : PREVIEW,
			},
			deployment: {
				sha: overrides.sha ?? SHA.toUpperCase(),
				environment: overrides.environment ?? "Preview",
				production_environment: overrides.production ?? false,
			},
			repository: { full_name: REPO },
		};
	}

	it("成功した production でない deployment から sha・URL・repo を読む", () => {
		expect(readPreviewDeployment(payload())).toEqual({
			repo: REPO,
			sha: SHA,
			environmentUrl: PREVIEW,
		});
	});

	it.each<[string, Parameters<typeof payload>[0]]>([
		["成功していない", { state: "in_progress" }],
		["失敗した", { state: "failure" }],
		["URL の無い", { url: null }],
		["空の URL の", { url: "" }],
		["http(s) でない URL の", { url: "javascript:alert(1)" }],
		["production と印の付いた", { production: true }],
		["名前が Production の", { environment: "Production" }],
		["Vercel の production の", { environment: "Production – app" }],
		["Cloudflare Pages の production の", { environment: "app (Production)" }],
		["sha の壊れた", { sha: "main" }],
	])("%s deployment は無視する", (_, overrides) => {
		expect(readPreviewDeployment(payload(overrides))).toBeNull();
	});

	it("形の違う payload は無視する", () => {
		expect(readPreviewDeployment(null)).toBeNull();
		expect(readPreviewDeployment({ deployment_status: {} })).toBeNull();
	});
});

describe("result と deployment から1回だけ撮る", () => {
	let run: SqlRun;
	let store: PreviewStore;

	beforeEach(() => {
		run = threadDatabase();
		store = new PreviewStore(run, () => 1_700_000_000_000);
	});

	async function shoot(handed: PreviewTarget | null) {
		const browser = fakeBrowser();
		const { bucket, objects } = fakeBucket();
		const post =
			handed === null
				? null
				: await capturePreview(
						{ launch: browser.launch, bucket },
						handed,
						PR_URL,
						"ja",
					);
		return { post, browser, objects };
	}

	const paths = ["/", "/settings"];
	const expectedPost = {
		kind: "screenshots",
		text: `[PR #110](${PR_URL}) の preview ができた: ${PREVIEW}`,
		images: [
			{ path: "/", key: key(1) },
			{ path: "/settings", key: key(2) },
		],
	};

	it("result が先なら deployment で撮る", async () => {
		expect(store.pathsArrived(REPO, 110, paths)).toBeNull();
		const handed = store.deploymentArrived(REPO, 110, SHA, PREVIEW);
		const { post, objects } = await shoot(handed);

		expect(post).toEqual(expectedPost);
		expect(objects.get(key(2))).toEqual({
			text: `png of ${PREVIEW}settings`,
			contentType: "image/png",
		});
		expect(store.deploymentArrived(REPO, 110, SHA, PREVIEW)).toBeNull();
		expect(store.pathsArrived(REPO, 110, paths)).toBeNull();
	});

	it("deployment が先なら result で撮る", async () => {
		expect(store.deploymentArrived(REPO, 110, SHA, PREVIEW)).toBeNull();
		const handed = store.pathsArrived("Omni-Stove/Agent", 110, paths);
		expect(handed).toEqual(target(paths));
		const { post } = await shoot(handed);

		expect(post).toEqual(expectedPost);
		expect(store.pathsArrived(REPO, 110, paths)).toBeNull();
		expect(store.deploymentArrived(REPO, 110, SHA, PREVIEW)).toBeNull();
	});

	it("新しい commit の deployment は撮り、撮った commit にまた戻っても撮らない", () => {
		store.pathsArrived(REPO, 110, paths);
		expect(store.deploymentArrived(REPO, 110, SHA, PREVIEW)).not.toBeNull();
		expect(store.deploymentArrived(REPO, 110, NEXT_SHA, PREVIEW)).toEqual(
			target(paths, NEXT_SHA),
		);
		expect(store.deploymentArrived(REPO, 110, SHA, PREVIEW)).toBeNull();
	});

	it("result が出し直されたら、次の commit からその画面を撮る", () => {
		store.pathsArrived(REPO, 110, paths);
		store.deploymentArrived(REPO, 110, SHA, PREVIEW);
		expect(store.pathsArrived(REPO, 110, ["/billing"])).toBeNull();
		const next = store.deploymentArrived(REPO, 110, NEXT_SHA, PREVIEW);
		expect(next?.paths).toEqual(["/billing"]);
	});

	it("別の PR は別に数える", () => {
		store.pathsArrived(REPO, 110, paths);
		store.deploymentArrived(REPO, 110, SHA, PREVIEW);
		store.pathsArrived(REPO, 111, []);
		expect(store.deploymentArrived(REPO, 111, SHA, PREVIEW)).toEqual({
			...target([]),
			prNumber: 111,
		});
	});

	it("preview_paths が無ければ、ブラウザを起こさず URL と PR のリンクだけを出す", async () => {
		store.deploymentArrived(REPO, 110, SHA, PREVIEW);
		const handed = store.pathsArrived(REPO, 110, []);
		const { post, browser, objects } = await shoot(handed);

		expect(post).toEqual({
			kind: "markdown",
			text: `[PR #110](${PR_URL}) の preview ができた: ${PREVIEW}`,
		});
		expect(browser.launches()).toBe(0);
		expect(objects.size).toBe(0);
	});
});

describe("shootPreview", () => {
	it("1枚が撮れなくても残りを撮り、撮れなかった画面を本文に書く", async () => {
		const browser = fakeBrowser({ fail: [`${PREVIEW}broken`] });
		const { bucket, objects } = fakeBucket([key(3)]);
		const shots = await shootPreview(
			{ launch: browser.launch, bucket },
			target(["/", "/broken", "/stored-nowhere", "/settings"]),
		);

		expect(shots).toEqual({
			images: [
				{ path: "/", key: key(1) },
				{ path: "/settings", key: key(4) },
			],
			failed: [
				{ path: "/broken", reason: "open" },
				{ path: "/stored-nowhere", reason: "store" },
			],
			skipped: [],
			signedOut: null,
		});
		expect([...objects.keys()]).toEqual([key(1), key(4)]);
		expect(browser.openSessions()).toBe(0);

		const post = previewPost(
			{ prNumber: 110, prUrl: PR_URL, environmentUrl: PREVIEW },
			shots,
			"ja",
		);
		expect(post).toEqual({
			kind: "screenshots",
			text: [
				`[PR #110](${PR_URL}) の preview ができた: ${PREVIEW}`,
				"",
				"撮れなかった画面:",
				"- `/broken`（開けなかった）",
				"- `/stored-nowhere`（画像を保存できなかった）",
			].join("\n"),
			images: shots.images,
		});
		expect(
			previewPost(
				{ prNumber: 110, prUrl: PR_URL, environmentUrl: PREVIEW },
				shots,
				"en",
			),
		).toEqual({
			kind: "screenshots",
			text: [
				`The preview of [PR #110](${PR_URL}) is ready: ${PREVIEW}`,
				"",
				"Pages that could not be captured:",
				"- `/broken` (could not open it)",
				"- `/stored-nowhere` (could not save the image)",
			].join("\n"),
			images: shots.images,
		});
	});

	it("preview の外を指す path は開かない", async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		const shots = await shootPreview(
			{ launch: browser.launch, bucket },
			target([
				"//evil.example.com/",
				"/\\evil.example.com/",
				"https://evil.example.com/",
				"settings",
				"/ok",
			]),
		);

		expect(browser.opened).toEqual([`${PREVIEW}ok`]);
		expect(shots.images).toEqual([{ path: "/ok", key: key(5) }]);
		expect(shots.failed.map(({ reason }) => reason)).toEqual([
			"outside",
			"outside",
			"outside",
			"outside",
		]);
	});

	it("どの path も preview の外ならブラウザを起こさない", async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		await shootPreview(
			{ launch: browser.launch, bucket },
			target(["//evil.example.com/"]),
		);
		expect(browser.launches()).toBe(0);
	});

	it(`${MAX_PREVIEW_SHOTS} 枚を超えた分と重なった path は撮らない`, async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		const paths = Array.from(
			{ length: MAX_PREVIEW_SHOTS + 2 },
			(_, i) => `/p${i + 1}`,
		);
		const shots = await shootPreview(
			{ launch: browser.launch, bucket },
			target(["/p1", ...paths]),
		);

		expect(shots.images).toHaveLength(MAX_PREVIEW_SHOTS);
		expect(shots.skipped).toEqual(paths.slice(MAX_PREVIEW_SHOTS));
		const post = previewPost(
			{ prNumber: 110, prUrl: PR_URL, environmentUrl: PREVIEW },
			shots,
			"ja",
		);
		expect(post.text).toContain(
			`${MAX_PREVIEW_SHOTS} 枚を超えたので撮らなかった画面:\n- \`/p11\`\n- \`/p12\``,
		);
		const english = previewPost(
			{ prNumber: 110, prUrl: PR_URL, environmentUrl: PREVIEW },
			shots,
			"en",
		);
		expect(english.text).toContain(
			`Pages not captured because there were more than ${MAX_PREVIEW_SHOTS}:\n- \`/p11\`\n- \`/p12\``,
		);
	});

	it("ブラウザを起こせなければ、どの画面も撮れなかったと書く", async () => {
		const browser = fakeBrowser({ launchFails: true });
		const { bucket } = fakeBucket();
		const shots = await shootPreview(
			{ launch: browser.launch, bucket },
			target(["/", "/settings"]),
		);
		expect(shots.images).toEqual([]);
		expect(shots.failed).toEqual([
			{ path: "/", reason: "browser" },
			{ path: "/settings", reason: "browser" },
		]);
	});
});

describe("preview へのログイン", () => {
	it("撮る前に loginPath で fields を入力して submit を押し、資格情報は投稿にもログにも出さない", async () => {
		const browser = fakeBrowser({
			fail: [`${PREVIEW}broken`],
			// A browser error may quote the URL a GET form sent the password to.
			failWith: `(from ${PREVIEW}login?password=${encodeURIComponent(PASSWORD)} and ${PASSWORD})`,
		});
		const { bucket } = fakeBucket();
		const post = await capturePreview(
			{ launch: browser.launch, bucket, login: await logins() },
			target(["/settings", "/broken"]),
			PR_URL,
			"ja",
		);

		expect(browser.opened).toEqual([
			`${PREVIEW}login`,
			`${PREVIEW}settings`,
			`${PREVIEW}broken`,
		]);
		expect(browser.typed).toEqual([
			{ selector: "#email", value: "preview@example.com" },
			{ selector: "#password", value: PASSWORD },
		]);
		expect(browser.submitted).toEqual(["button[type=submit]"]);
		expect(post).toEqual({
			kind: "screenshots",
			text: [
				`[PR #110](${PR_URL}) の preview ができた: ${PREVIEW}`,
				"",
				"撮れなかった画面:",
				"- `/broken`（開けなかった）",
			].join("\n"),
			images: [{ path: "/settings", key: key(1) }],
		});

		const everything = JSON.stringify(post) + logged.join("\n");
		expect(logged.join("\n")).toContain("[redacted]");
		expect(everything).not.toContain(PASSWORD);
		expect(everything).not.toContain(encodeURIComponent(PASSWORD));
		expect(everything).not.toContain("preview@example.com");
	});

	it("ログインのページが preview の外へ移ったら、入力せずにどの画面も撮らない", async () => {
		const browser = fakeBrowser({
			redirect: { [`${PREVIEW}login`]: "https://idp.example.com/sign-in" },
		});
		const { bucket, objects } = fakeBucket();
		const post = await capturePreview(
			{ launch: browser.launch, bucket, login: await logins() },
			target(["/", "/settings"]),
			PR_URL,
			"ja",
		);

		expect(browser.typed).toEqual([]);
		expect(objects.size).toBe(0);
		expect(post.text).toContain("- `/`（ログインできなかった）");
		expect(post.text).toContain("- `/settings`（ログインできなかった）");
		expect(browser.openSessions()).toBe(0);
	});

	it("英語のスレッドには、ログインできなかった画面を英語で書く", async () => {
		const browser = fakeBrowser({
			redirect: { [`${PREVIEW}login`]: "https://idp.example.com/sign-in" },
		});
		const { bucket } = fakeBucket();
		const post = await capturePreview(
			{ launch: browser.launch, bucket, login: await logins() },
			target(["/"]),
			PR_URL,
			"en",
		);
		expect(post.text).toBe(
			[
				`The preview of [PR #110](${PR_URL}) is ready: ${PREVIEW}`,
				"",
				"Pages that could not be captured:",
				"- `/` (could not log in)",
			].join("\n"),
		);
	});

	it("ログイン情報が読めなければ撮らず、その中身をログに出さない", async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		const other = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
		const post = await capturePreview(
			{ launch: browser.launch, bucket, login: await logins(other) },
			target(["/"]),
			PR_URL,
			"ja",
		);

		expect(browser.launches()).toBe(0);
		expect(post.text).toContain("- `/`（ログインできなかった）");
		expect(logged.join("\n")).toContain(
			"the sign-in of Omni-Stove/Agent cannot be read",
		);
		expect(logged.join("\n")).not.toContain(PASSWORD);
	});

	it("repo の設定が無ければログインせずに撮る", async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		const store = await loginStore();
		await store.remove("omni-stove/AGENT");
		const shots = await shootPreview(
			{ launch: browser.launch, bucket, login: (repo) => store.find(repo) },
			target(["/"]),
		);
		expect(browser.opened).toEqual([PREVIEW]);
		expect(browser.typed).toEqual([]);
		expect(shots.images).toEqual([{ path: "/", key: key(1) }]);
		expect(shots.signedOut).toBeNull();
	});

	it.each<[string, string, string]>([
		[
			"登録したホストと違う",
			"https://pr-110.attacker.example.net/",
			"preview のホストが、ログインしてよいと登録したホストと違う",
		],
		[
			"接尾辞の外の",
			"https://preview.example.com.attacker.example.net/",
			"preview のホストが、ログインしてよいと登録したホストと違う",
		],
		[
			"http の",
			"http://pr-110.preview.example.com/",
			"preview の URL が https でない",
		],
		[
			"ポートの付いた",
			"https://pr-110.preview.example.com:8443/",
			"preview の URL が https でない",
		],
	])(
		"%s environment_url では、ログインのページを開かず入力せずに撮り、理由を添える",
		async (_, url, reason) => {
			const browser = fakeBrowser();
			const { bucket } = fakeBucket();
			const post = await capturePreview(
				{ launch: browser.launch, bucket, login: await logins() },
				{ ...target(["/"]), environmentUrl: url },
				PR_URL,
				"ja",
			);

			expect(browser.opened).toEqual([url]);
			expect(browser.typed).toEqual([]);
			expect(browser.submitted).toEqual([]);
			expect(post).toEqual({
				kind: "screenshots",
				text: [
					`[PR #110](${PR_URL}) の preview ができた: ${url}`,
					"",
					`ログインせずに撮った: ${reason}`,
				].join("\n"),
				images: [{ path: "/", key: key(1) }],
			});
			expect(logged.join("\n")).not.toContain(PASSWORD);
		},
	);

	it("ホストが未登録の設定では、ログインせずに撮り、設定し直すよう添える", async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		const post = await capturePreview(
			{
				launch: browser.launch,
				bucket,
				login: await logins(undefined, { ...LOGIN, host: null }),
			},
			target(["/"]),
			PR_URL,
			"en",
		);

		expect(browser.opened).toEqual([PREVIEW]);
		expect(browser.typed).toEqual([]);
		expect(post).toEqual({
			kind: "screenshots",
			text: [
				`The preview of [PR #110](${PR_URL}) is ready: ${PREVIEW}`,
				"",
				"Captured without signing in: no host to sign in to is registered; previews are signed in to once an admin sets the sign-in again with its host.",
			].join("\n"),
			images: [{ path: "/", key: key(1) }],
		});
	});

	it("登録したホストそのものでもログインして撮る", async () => {
		const browser = fakeBrowser();
		const { bucket } = fakeBucket();
		const shots = await shootPreview(
			{
				launch: browser.launch,
				bucket,
				login: await logins(undefined, {
					...LOGIN,
					host: "pr-110.preview.example.com",
				}),
			},
			target(["/"]),
		);
		expect(browser.opened).toEqual([`${PREVIEW}login`, PREVIEW]);
		expect(browser.submitted).toEqual(["button[type=submit]"]);
		expect(shots.images).toEqual([{ path: "/", key: key(1) }]);
		expect(shots.signedOut).toBeNull();
	});

	it("ログインのあと、登録したホストの外へ移った画面は撮らない", async () => {
		const browser = fakeBrowser({
			redirect: { [`${PREVIEW}away`]: "https://elsewhere.example.org/" },
		});
		const { bucket, objects } = fakeBucket();
		const shots = await shootPreview(
			{ launch: browser.launch, bucket, login: await logins() },
			target(["/away", "/settings"]),
		);
		expect(shots.images).toEqual([{ path: "/settings", key: key(2) }]);
		expect(shots.failed).toEqual([{ path: "/away", reason: "outside" }]);
		expect([...objects.keys()]).toEqual([key(2)]);
	});
});
