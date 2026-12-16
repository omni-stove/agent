import {
	ACCESS_JWT_HEADER,
	AccessKeys,
	AccessKeysUnavailableError,
	accessConfig,
	verifyAccessJwt,
} from "./access";

/**
 * The Worker's bindings. The Access variables are set as secrets (`wrangler secret put`) rather than `vars`, so a
 * deploy does not overwrite them with the values in `wrangler.jsonc`; that is also why they are not in the generated
 * `CloudflareBindings`, unless a local `.dev.vars` sets them, which this intersection still accepts.
 */
export type Env = CloudflareBindings & {
	/** The Access team's host, such as `example.cloudflareaccess.com`. Without it every request is refused. */
	ACCESS_TEAM_DOMAIN?: string;
	/** The Access application's Audience (AUD) tag. Without it every request is refused. */
	ACCESS_AUD?: string;
	/** `"true"` skips the Access check, but only for a request to localhost, which only `wrangler dev` serves. */
	ACCESS_DEV_BYPASS?: string;
};

/**
 * A page id is at least 128 bits of randomness in base64url (22 characters) and at most 128 characters. Only these
 * characters are allowed, so no id can turn the R2 key into one outside `pages/`.
 */
const PAGE_ID = /^[A-Za-z0-9_-]{22,128}$/;

/**
 * The pages are written by the agent, which can be steered by what people post, so a page may only run its own inline
 * script and style: it cannot load or send anything (`default-src 'none'`, `connect-src`, `form-action`), and the
 * `sandbox` gives it an opaque origin so its script cannot read this host's cookies or storage.
 */
export const CONTENT_SECURITY_POLICY = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	"img-src data: blob:",
	"font-src data:",
	"media-src data: blob:",
	"connect-src 'none'",
	"form-action 'none'",
	"frame-src 'none'",
	"worker-src 'none'",
	"object-src 'none'",
	"manifest-src 'none'",
	"base-uri 'none'",
	"frame-ancestors 'none'",
	"sandbox allow-scripts",
].join("; ");

const COMMON_HEADERS: Record<string, string> = {
	"Content-Security-Policy": CONTENT_SECURITY_POLICY,
	"Cache-Control": "no-store, private",
	"X-Robots-Tag": "noindex, nofollow, noarchive",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
};

// A deployed Worker is only reached through its own host name, so a request to one of these comes from `wrangler dev`.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Answers `GET /<id>` (and `HEAD`) with the R2 object `pages/<id>.html`, to a request that carries a valid Access JWT.
 * Every other path is 404, so there is no listing and no key outside `pages/` can be read. The Access check runs
 * before the path is looked at, so a caller without a JWT cannot learn which ids exist.
 *
 * @param request The incoming request.
 * @param env The Worker's bindings.
 * @param keys The Access signing keys; `index.ts` keeps one for the isolate and tests pass their own.
 * @param now The current time in milliseconds, for the token's expiry.
 */
export async function handleRequest(
	request: Request,
	env: Env,
	keys: AccessKeys,
	now: number = Date.now(),
): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return text(405, "Method Not Allowed", { Allow: "GET, HEAD" });
	}

	const url = new URL(request.url);
	if (!(env.ACCESS_DEV_BYPASS === "true" && LOCAL_HOSTS.has(url.hostname))) {
		const config = accessConfig(env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
		if (!config) {
			console.error(
				"ACCESS_TEAM_DOMAIN or ACCESS_AUD is not set; refusing every request",
			);
			return text(403, "Forbidden");
		}
		try {
			const verdict = await verifyAccessJwt(
				request.headers.get(ACCESS_JWT_HEADER),
				config,
				keys,
				Math.floor(now / 1000),
			);
			if (!verdict.ok) {
				console.warn(
					`Refused a request to ${url.pathname}: ${verdict.reason}`,
				);
				return text(403, "Forbidden");
			}
		} catch (error) {
			if (error instanceof AccessKeysUnavailableError) {
				console.error(error);
				return text(503, "Service Unavailable");
			}
			throw error;
		}
	}

	const id = url.pathname.slice(1);
	if (!PAGE_ID.test(id)) return text(404, "Not Found");
	const key = `pages/${id}.html`;

	if (request.method === "HEAD") {
		const head = await env.PAGES.head(key);
		if (!head) return text(404, "Not Found");
		return new Response(null, { status: 200, headers: htmlHeaders() });
	}
	const object = await env.PAGES.get(key);
	if (!object) return text(404, "Not Found");
	return new Response(object.body, { status: 200, headers: htmlHeaders() });
}

function htmlHeaders(): Headers {
	return new Headers({
		...COMMON_HEADERS,
		"Content-Type": "text/html; charset=utf-8",
	});
}

function text(
	status: number,
	body: string,
	extra: Record<string, string> = {},
): Response {
	return new Response(body, {
		status,
		headers: {
			...COMMON_HEADERS,
			...extra,
			"Content-Type": "text/plain; charset=utf-8",
		},
	});
}

const accessKeys = new AccessKeys();

export default {
	fetch(request, env) {
		return handleRequest(request, env, accessKeys);
	},
} satisfies ExportedHandler<Env>;
