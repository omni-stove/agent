import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_JWT_HEADER, AccessKeys } from "./access";
import { CONTENT_SECURITY_POLICY, type Env, handleRequest } from "./index";

const TEAM = "example.cloudflareaccess.com";
const AUD = "aud-tag";
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const NOW_SECONDS = NOW / 1000;
const ID = "AbCdEfGhIjKlMnOpQrStUv";
const HTML = "<!doctype html><p>hello</p>";

const RSA = {
	name: "RSASSA-PKCS1-v1_5",
	modulusLength: 2048,
	publicExponent: new Uint8Array([1, 0, 1]),
	hash: "SHA-256",
};

let signingKey: CryptoKey;
let otherKey: CryptoKey;
let publicJwk: JsonWebKey;

async function rsaKeyPair(): Promise<CryptoKeyPair> {
	const pair = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
	return pair as CryptoKeyPair;
}

beforeAll(async () => {
	const pair = await rsaKeyPair();
	signingKey = pair.privateKey;
	publicJwk = (await crypto.subtle.exportKey(
		"jwk",
		pair.publicKey,
	)) as JsonWebKey;
	otherKey = (await rsaKeyPair()).privateKey;
});

function base64Url(bytes: Uint8Array | string): string {
	const data =
		typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
	let binary = "";
	for (const byte of data) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function jwt(
	claims: Record<string, unknown> = {},
	header: Record<string, unknown> = {},
	key: CryptoKey = signingKey,
): Promise<string> {
	const head = base64Url(
		JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT", ...header }),
	);
	const body = base64Url(
		JSON.stringify({
			iss: `https://${TEAM}`,
			aud: [AUD],
			exp: NOW_SECONDS + 600,
			iat: NOW_SECONDS - 10,
			nbf: NOW_SECONDS - 10,
			email: "someone@example.com",
			...claims,
		}),
	);
	const signed = new TextEncoder().encode(`${head}.${body}`);
	const signature = await crypto.subtle.sign(RSA, key, signed);
	return `${head}.${body}.${base64Url(new Uint8Array(signature))}`;
}

let objects: Map<string, string>;
let fetchCerts: ReturnType<typeof vi.fn>;

function env(overrides: Partial<Env> = {}): Env {
	const bucket = {
		get: vi.fn(async (key: string) => {
			const value = objects.get(key);
			return value === undefined ? null : { body: value };
		}),
		head: vi.fn(async (key: string) => (objects.has(key) ? {} : null)),
	};
	return {
		PAGES: bucket as unknown as R2Bucket,
		ACCESS_TEAM_DOMAIN: TEAM,
		ACCESS_AUD: AUD,
		...overrides,
	};
}

function keys(): AccessKeys {
	return new AccessKeys(fetchCerts as unknown as typeof fetch, () => NOW);
}

interface RequestOptions {
	token?: string | null;
	env?: Env;
	method?: string;
	host?: string;
	keys?: AccessKeys;
}

async function get(path: string, options: RequestOptions = {}) {
	const token = options.token === undefined ? await jwt() : options.token;
	const headers = new Headers();
	if (token !== null) headers.set(ACCESS_JWT_HEADER, token);
	const host = options.host ?? "pages.example.com";
	const request = new Request(`https://${host}${path}`, {
		method: options.method ?? "GET",
		headers,
	});
	return handleRequest(
		request,
		options.env ?? env(),
		options.keys ?? keys(),
		NOW,
	);
}

beforeEach(() => {
	objects = new Map([
		[`pages/${ID}.html`, HTML],
		["snapshots/secret.txt", "secret"],
		["pages/secret.txt", "secret"],
	]);
	fetchCerts = vi.fn(async () => {
		const body = JSON.stringify({ keys: [{ ...publicJwk, kid: "k1" }] });
		return new Response(body, {
			headers: { "Content-Type": "application/json" },
		});
	});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("handleRequest", () => {
	it("serves pages/<id>.html to a request with a valid Access JWT", async () => {
		const response = await get(`/${ID}`);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe(HTML);
		expect(response.headers.get("Content-Type")).toBe(
			"text/html; charset=utf-8",
		);
		expect(fetchCerts).toHaveBeenCalledWith(
			`https://${TEAM}/cdn-cgi/access/certs`,
		);
	});

	it("sends the headers that sandbox the page and keep it out of caches, indexes and Referers", async () => {
		const response = await get(`/${ID}`);
		expect(response.headers.get("Content-Security-Policy")).toBe(
			CONTENT_SECURITY_POLICY,
		);
		expect(CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
		expect(CONTENT_SECURITY_POLICY).toContain("connect-src 'none'");
		expect(CONTENT_SECURITY_POLICY).toContain("form-action 'none'");
		expect(CONTENT_SECURITY_POLICY).toContain("script-src 'unsafe-inline'");
		expect(CONTENT_SECURITY_POLICY).toMatch(/sandbox allow-scripts$/);
		expect(CONTENT_SECURITY_POLICY).not.toContain("allow-same-origin");
		expect(response.headers.get("Cache-Control")).toBe("no-store, private");
		expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
		expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
	});

	it("answers HEAD without a body", async () => {
		const response = await get(`/${ID}`, { method: "HEAD" });
		expect(response.status).toBe(200);
		expect(response.body).toBeNull();
	});

	it("answers 404 for an id that has no page", async () => {
		const response = await get("/ZZZZZZZZZZZZZZZZZZZZZZ");
		expect(response.status).toBe(404);
		expect(response.headers.get("Cache-Control")).toBe("no-store, private");
	});

	it.each([
		"/",
		"/pages/",
		`/pages/${ID}.html`,
		`/${ID}.html`,
		`/${ID}/`,
		"/snapshots/secret.txt",
		"/..%2Fsnapshots%2Fsecret",
		"/%2E%2E/snapshots/secret",
		"/secret.txt",
		"/short",
		`/${"a".repeat(129)}`,
	])("never reads a key for a path other than /<id>: %s", async (path) => {
		const bucket = env();
		const response = await get(path, { env: bucket });
		expect(response.status).toBe(404);
		expect(bucket.PAGES.get).not.toHaveBeenCalled();
	});

	it("refuses methods other than GET and HEAD", async () => {
		const response = await get(`/${ID}`, { method: "POST" });
		expect(response.status).toBe(405);
		expect(response.headers.get("Allow")).toBe("GET, HEAD");
	});

	it("refuses a request without an Access JWT before looking at the bucket", async () => {
		const bucket = env();
		const response = await get(`/${ID}`, { token: null, env: bucket });
		expect(response.status).toBe(403);
		expect(bucket.PAGES.get).not.toHaveBeenCalled();
	});

	it.each<[string, Partial<Env>]>([
		["the team domain is missing", { ACCESS_TEAM_DOMAIN: undefined }],
		["the audience is empty", { ACCESS_AUD: "" }],
		["the team domain is not a host", { ACCESS_TEAM_DOMAIN: "not a host" }],
	])("refuses every request when %s", async (_, overrides) => {
		const response = await get(`/${ID}`, { env: env(overrides) });
		expect(response.status).toBe(403);
		expect(fetchCerts).not.toHaveBeenCalled();
	});

	it("accepts a team domain written as a URL", async () => {
		const teamUrl = env({ ACCESS_TEAM_DOMAIN: `https://${TEAM}/` });
		const response = await get(`/${ID}`, { env: teamUrl });
		expect(response.status).toBe(200);
	});

	it.each<[string, () => Promise<string>]>([
		["signed by another key", () => jwt({}, {}, otherKey)],
		["from another team", () => jwt({ iss: "https://other.example" })],
		["for another application", () => jwt({ aud: ["other"] })],
		["without an aud", () => jwt({ aud: undefined })],
		["that has expired", () => jwt({ exp: NOW_SECONDS })],
		["without an exp", () => jwt({ exp: undefined })],
		["that is not valid yet", () => jwt({ nbf: NOW_SECONDS + 3600 })],
		["with alg none", () => jwt({}, { alg: "none" })],
		["with HS256", () => jwt({}, { alg: "HS256" })],
		["with an unknown kid", () => jwt({}, { kid: "k2" })],
		["without a kid", () => jwt({}, { kid: undefined })],
		["that is not a JWT", async () => "not-a-jwt"],
		[
			"whose payload was changed after signing",
			async () => {
				const [head, , signature] = (await jwt()).split(".");
				const claims = { iss: `https://${TEAM}`, aud: [AUD], exp: 9e9 };
				return `${head}.${base64Url(JSON.stringify(claims))}.${signature}`;
			},
		],
	])("refuses a JWT %s", async (_, token) => {
		const response = await get(`/${ID}`, { token: await token() });
		expect(response.status).toBe(403);
	});

	it("accepts aud given as a single string", async () => {
		const response = await get(`/${ID}`, { token: await jwt({ aud: AUD }) });
		expect(response.status).toBe(200);
	});

	it("answers 503 when the signing keys cannot be fetched", async () => {
		fetchCerts.mockResolvedValue(new Response("down", { status: 502 }));
		const response = await get(`/${ID}`);
		expect(response.status).toBe(503);
	});

	it("reuses the fetched keys, and refetches them at most once a minute for an unknown kid", async () => {
		const shared = keys();
		const unknownKid = await jwt({}, { kid: "k2" });
		await get(`/${ID}`, { keys: shared });
		await get(`/${ID}`, { keys: shared });
		await get(`/${ID}`, { keys: shared, token: unknownKid });
		expect(fetchCerts).toHaveBeenCalledTimes(1);
	});

	describe("ACCESS_DEV_BYPASS", () => {
		function bypass(value: string): Env {
			return env({
				ACCESS_TEAM_DOMAIN: undefined,
				ACCESS_AUD: undefined,
				ACCESS_DEV_BYPASS: value,
			});
		}

		it("skips the Access check for localhost when it is true", async () => {
			for (const host of ["localhost:8789", "127.0.0.1:8789"]) {
				const options = { token: null, env: bypass("true"), host };
				expect((await get(`/${ID}`, options)).status).toBe(200);
			}
		});

		it("does not skip the check for any other host", async () => {
			const options = { token: null, env: bypass("true") };
			expect((await get(`/${ID}`, options)).status).toBe(403);
		});

		it("does not skip the check for a value other than true", async () => {
			const options = { token: null, env: bypass("1"), host: "localhost" };
			expect((await get(`/${ID}`, options)).status).toBe(403);
		});
	});
});
