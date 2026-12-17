import { Hono } from "hono";
import type { PublicChannelCheck } from "../api-tokens/checks";
import {
	API_TOKEN_PREFIX,
	type ApiToken,
	type ApiTokenStore,
	apiTokensFor,
	sha256Hex,
} from "../api-tokens/store";
import type { ChatChannel } from "../channels/resolver";
import { platformOfThread } from "../chat/platforms";
import type { ChatUser, Env, UnattendedRun } from "../types";
import { defuseMentions } from "./mentions";
import { turnApiWords } from "./messages";
import { type ApiTurnRecord, type ApiTurnStore, apiTurnsFor } from "./store";

/** Where outside programs ask the agent for a turn. */
export const TURNS_API_PATH = "/api/turns";

/** The longest prompt the API takes, in characters (code points). */
export const MAX_PROMPT_LENGTH = 4000;

/** How many turns one token may ask for within {@link TURNS_WINDOW_MS}. */
export const TURNS_PER_WINDOW = 30;

/** The window {@link TURNS_PER_WINDOW} is counted over. */
export const TURNS_WINDOW_MS = 60 * 60 * 1000;

// Well above a prompt of MAX_PROMPT_LENGTH characters in JSON, even escaped, so that only a body far too large to be
// one is read no further.
const MAX_BODY_BYTES = 64 * 1024;
const IDEMPOTENCY_KEY = /^[\x21-\x7E]{1,255}$/;
const BEARER = /^Bearer[ \t]+(\S+)[ \t]*$/i;

/** Posts what a turn asked through the API says, as the agent. */
export interface TurnApiPoster {
	/**
	 * Posts Markdown at the top level of `channel` (`IngressAgent.postToChannel`).
	 *
	 * @returns The Chat SDK thread ID of the replies to the post.
	 */
	postToChannel(channel: ChatChannel, markdown: string): Promise<string>;
	/** Posts Markdown in the thread `threadId`. */
	postToThread(threadId: string, markdown: string): Promise<void>;
}

/** Whether a token may still be used, asked of the platforms on every request. None of them throws. */
export interface TurnApiChecks {
	/** Whether `user` is an admin of the agent (`anyAdmin`). */
	isAdmin(user: ChatUser): Promise<boolean>;
	/** Whether `user` may use the agent (`membershipFor`). */
	mayUse(user: ChatUser): Promise<boolean>;
	isPublic: PublicChannelCheck;
	/** Whether `channel` has the `api` tool group on (`disabledGroupsFor`); `false` when it cannot be read. */
	allowsApi(channel: ChatChannel): Promise<boolean>;
}

/** A turn the API took and posted, to be run by {@link executeApiTurn}. Plain data, so that it can be scheduled. */
export interface ApiTurnJob {
	/** The turn's row in D1's `api_turns`. */
	id: number;
	token: ApiToken;
	/** The thread of the post that opened the turn, where the answer is replied. */
	threadId: string;
	prompt: string;
	/** Set when recording the post as running failed; it is recorded again before the run. */
	unrecordedPostUrl?: { url: string | null };
}

/** What `POST /api/turns` reaches. */
export interface TurnApiDeps {
	tokens: Pick<ApiTokenStore, "authenticate" | "touch">;
	turns: ApiTurnStore;
	poster: TurnApiPoster;
	run: UnattendedRun;
	checks: TurnApiChecks;
	/**
	 * Hands a turn taken to somewhere that runs it to the end after the response, however long the run takes
	 * (`Ingress.takeApiTurn`, which runs {@link executeApiTurn} from a schedule of the ingress Agent). Without it, or
	 * when it throws, the turn is run in the request's `waitUntil`, which the Workers runtime cuts 30 seconds after
	 * the response.
	 */
	defer?: (job: ApiTurnJob) => Promise<void>;
}

/** What `POST /api/turns` answers with 202, the same for every retry of a request. */
export interface TurnAccepted {
	status: "accepted";
	/** The link to the post in the token's channel, in whose thread the answer is replied; `null` when none could be made. */
	post_url: string | null;
}

/** Returns the stores of `POST /api/turns` over the Worker's D1. */
export function d1TurnApiStores(
	env: Pick<Env, "DB">,
): Pick<TurnApiDeps, "tokens" | "turns"> {
	return { tokens: apiTokensFor(env), turns: apiTurnsFor(env) };
}

/**
 * The API with which an outside program asks the agent to look into something in one channel, with a token an admin
 * issued there (`api_token`): `POST /api/turns` with `Authorization: Bearer <token>`, an `Idempotency-Key` header
 * (1 to 255 printable ASCII characters) and the JSON body `{ "prompt": "…" }` of at most {@link MAX_PROMPT_LENGTH}
 * characters.
 *
 * A request taken is posted at the top level of the token's channel, in the token's language, with the token's name
 * and the prompt quoted (its mentions defused, so that no one is notified); then the response is sent, and the prompt
 * is run as the token's issuer ({@link executeApiTurn}) after it, handed to `deps.defer` or else through `waitUntil`,
 * with the answer replied in the post's thread. Neither the token nor the prompt is stored or logged: the token is looked up by its SHA-256, and a
 * request by the SHA-256 of its prompt.
 *
 * Responses, all JSON:
 *
 * - 202 {@link TurnAccepted}: taken. A retry with the same `Idempotency-Key` and prompt gets the same answer and runs
 *   nothing again.
 * - 400: the key or the body is missing or not as above. 413: the body is far too large.
 * - 401: no bearer token, or one that is unknown or revoked.
 * - 403: the token's issuer is no longer an admin of the agent or may no longer use it, or its channel is no longer
 *   public or has turned the `api` tool group off.
 * - 409: the key was used with another prompt, or its first request is still being posted.
 * - 429: the token asked {@link TURNS_PER_WINDOW} times within the last hour; `Retry-After` tells when it may again.
 * - 502: the post could not be made; nothing was kept, so the same request may be retried.
 *
 * Mount it on the Worker's app with `app.route("/", turnApi(depsFor))`.
 *
 * @param depsFor Returns what the API reaches for the Worker's environment; its stores are D1's
 *   ({@link d1TurnApiStores}) outside of tests.
 */
export function turnApi(
	depsFor: (env: Env) => TurnApiDeps,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();

	app.post(TURNS_API_PATH, async (c) => {
		const deps = depsFor(c.env);
		const secret = BEARER.exec(c.req.header("Authorization") ?? "")?.[1] ?? "";
		const token = secret.startsWith(API_TOKEN_PREFIX)
			? await deps.tokens.authenticate(secret)
			: null;
		if (token === null || token.revokedAt !== null) {
			c.header("WWW-Authenticate", 'Bearer realm="turns"');
			return c.json({ error: "missing, unknown or revoked bearer token" }, 401);
		}

		const idempotencyKey = c.req.header("Idempotency-Key") ?? "";
		if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
			return c.json(
				{
					error:
						"Idempotency-Key must be given, as 1 to 255 printable ASCII characters",
				},
				400,
			);
		}
		const body = await readPrompt(c.req.raw);
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const { prompt } = body;

		const refusal = await refusalOf(deps.checks, token);
		if (refusal !== null) {
			console.warn(
				`API token ${token.id} (${token.name}) was refused: ${refusal}`,
			);
			return c.json({ error: refusal }, 403);
		}
		try {
			await deps.tokens.touch(token.id);
		} catch (error) {
			console.error(
				`could not record that API token ${token.id} was used`,
				error,
			);
		}

		const bodySha256 = await sha256Hex(prompt);
		const claim = await deps.turns.claim({
			tokenId: token.id,
			idempotencyKey,
			bodySha256,
			limit: TURNS_PER_WINDOW,
			windowMs: TURNS_WINDOW_MS,
		});
		if (claim.kind === "rate_limited") {
			c.header("Retry-After", String(claim.retryAfterSeconds));
			return c.json(
				{
					error: `the token asked ${TURNS_PER_WINDOW} times within the last hour`,
				},
				429,
			);
		}
		if (claim.kind === "existing") {
			return replay(claim.turn, bodySha256);
		}

		const turn = claim.turn;
		let threadId: string;
		try {
			threadId = await deps.poster.postToChannel(
				token.channel,
				turnApiWords(token.locale).request(
					defuseMentions(token.name),
					defuseMentions(prompt),
				),
			);
		} catch (error) {
			console.error(
				`the API turn ${turn.id} of token ${token.id} could not be posted to ${token.channel.platform} channel ${token.channel.channelId}`,
				error,
			);
			await deps.turns.release(turn.id).catch((releaseError: unknown) => {
				console.error(
					`the API turn ${turn.id} stays accepted until it is stale`,
					releaseError,
				);
			});
			return c.json({ error: "the request could not be posted" }, 502);
		}
		const postUrl =
			platformOfThread(threadId)?.parseThreadId(threadId)?.url ?? null;
		let recorded = true;
		try {
			await deps.turns.start(turn.id, { threadId, url: postUrl });
		} catch (error) {
			recorded = false;
			// The post is out, so the turn runs anyway: refusing now would have the caller post it a second time.
			console.error(
				`the API turn ${turn.id} was posted to ${threadId} but could not be recorded as running`,
				error,
			);
		}
		const job: ApiTurnJob = {
			id: turn.id,
			token,
			threadId,
			prompt,
			...(recorded ? {} : { unrecordedPostUrl: { url: postUrl } }),
		};
		let deferred = false;
		if (deps.defer !== undefined) {
			try {
				await deps.defer(job);
				deferred = true;
			} catch (error) {
				console.error(
					`the API turn ${turn.id} could not be handed off; running it within this request`,
					error,
				);
			}
		}
		if (!deferred) {
			c.executionCtx.waitUntil(executeApiTurn(deps, job));
		}
		const accepted: TurnAccepted = { status: "accepted", post_url: postUrl };
		return c.json(accepted, 202);
	});

	return app;
}

/** Answers a request under a key already recorded as `turn`: as the first time, or 409 when it cannot be. */
function replay(turn: ApiTurnRecord, bodySha256: string): Response {
	if (turn.bodySha256 !== bodySha256) {
		return Response.json(
			{
				error:
					"the Idempotency-Key was already used with another prompt; use a new key for a new request",
			},
			{ status: 409 },
		);
	}
	if (turn.status === "accepted") {
		return Response.json(
			{
				error:
					"the first request with this Idempotency-Key is still being posted; retry shortly",
			},
			{ status: 409 },
		);
	}
	const accepted: TurnAccepted = { status: "accepted", post_url: turn.postUrl };
	return Response.json(accepted, { status: 202 });
}

/**
 * Runs a turn the API took, as its token's issuer, and replies in its thread: the answer, a line that nothing was
 * found to tell when the run returns `null`, or that it failed when the run throws. The turn is then recorded as
 * `answered` or `failed`. Neither the prompt nor the answer is logged.
 *
 * Called by `POST /api/turns` after it responded, or by whatever `TurnApiDeps.defer` handed the turn to (the ingress
 * Agent's schedule). It does not throw: what fails is logged.
 */
export async function executeApiTurn(
	deps: Pick<TurnApiDeps, "run" | "poster" | "turns">,
	turn: ApiTurnJob,
): Promise<void> {
	const { token, threadId } = turn;
	if (turn.unrecordedPostUrl !== undefined) {
		// A row left `accepted` during a long run would be taken as stale and deleted, letting a retry post again.
		try {
			await deps.turns.start(turn.id, {
				threadId,
				url: turn.unrecordedPostUrl.url,
			});
		} catch (error) {
			console.error(
				`the API turn ${turn.id} could not be recorded as running again`,
				error,
			);
		}
	}
	const words = turnApiWords(token.locale);
	const settle = async (status: "answered" | "failed") => {
		try {
			await deps.turns.settle(turn.id, status, threadId);
		} catch (error) {
			console.error(
				`the API turn ${turn.id} could not be recorded as ${status}`,
				error,
			);
		}
	};
	let answer: string | null;
	try {
		answer = await deps.run({
			requestedBy: token.issuedBy,
			channelId: token.channel.channelId,
			threadId,
			prompt: turn.prompt,
			previousResult: null,
			trigger: "api",
		});
	} catch (error) {
		console.error(
			`the API turn ${turn.id} of token ${token.id} failed in ${threadId}`,
			error,
		);
		try {
			await deps.poster.postToThread(threadId, words.failed);
		} catch (postError) {
			console.error(
				`could not tell ${threadId} that the API turn ${turn.id} failed`,
				postError,
			);
		}
		await settle("failed");
		return;
	}
	try {
		await deps.poster.postToThread(threadId, answer ?? words.nothingToTell);
	} catch (error) {
		console.error(
			`the answer of the API turn ${turn.id} could not be posted to ${threadId}`,
			error,
		);
		await settle("failed");
		return;
	}
	await settle("answered");
}

/** Returns why `token` may not be used now, or `null` when it may. */
async function refusalOf(
	checks: TurnApiChecks,
	token: ApiToken,
): Promise<string | null> {
	const [isAdmin, mayUse, isPublic, allowsApi] = await Promise.all([
		checks.isAdmin(token.issuedBy),
		checks.mayUse(token.issuedBy),
		checks.isPublic(token.channel),
		checks.allowsApi(token.channel),
	]);
	if (!isAdmin) {
		return "the token's issuer is no longer an admin of the agent";
	}
	if (!mayUse) {
		return "the token's issuer may no longer use the agent";
	}
	if (!isPublic) {
		return "the token's channel is no longer a public channel";
	}
	if (!allowsApi) {
		return "the API is turned off in the token's channel";
	}
	return null;
}

/** Reads the body `{ "prompt": "…" }`, or why it cannot be taken. */
async function readPrompt(
	request: Request,
): Promise<
	{ ok: true; prompt: string } | { ok: false; status: 400 | 413; error: string }
> {
	const declared = Number(request.headers.get("Content-Length") ?? "0");
	if (declared > MAX_BODY_BYTES) {
		await request.body?.cancel();
		return { ok: false, status: 413, error: "the body is too large" };
	}
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.byteLength > MAX_BODY_BYTES) {
		return { ok: false, status: 413, error: "the body is too large" };
	}
	let body: unknown;
	try {
		body = JSON.parse(
			new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
		);
	} catch {
		return { ok: false, status: 400, error: "the body is not UTF-8 JSON" };
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return {
			ok: false,
			status: 400,
			error: 'the body must be an object: {"prompt": "…"}',
		};
	}
	const unknown = Object.keys(body).filter((key) => key !== "prompt");
	if (unknown.length > 0) {
		return {
			ok: false,
			status: 400,
			error: `the body has fields other than prompt: ${unknown.join(", ")}`,
		};
	}
	const prompt = (body as { prompt?: unknown }).prompt;
	if (typeof prompt !== "string" || prompt.trim() === "") {
		return {
			ok: false,
			status: 400,
			error: "prompt must be a string that is not blank",
		};
	}
	if ([...prompt].length > MAX_PROMPT_LENGTH) {
		return {
			ok: false,
			status: 400,
			error: `prompt must be at most ${MAX_PROMPT_LENGTH} characters`,
		};
	}
	return { ok: true, prompt };
}
