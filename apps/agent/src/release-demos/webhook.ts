import type { CardElement } from "chat";
import { Hono } from "hono";
import type { ChatChannel } from "../channels/resolver";
import {
	type ChannelBindingStore,
	channelBindingsFor,
} from "../channels/store";
import type { ToolGroup } from "../conversation/tool-groups";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { usageLedgerFor } from "../metrics/ledger";
import { workflowUsage } from "../metrics/workflow-usage";
import {
	channelsWithGroupOn,
	type SettingsStore,
	settingsStoreFor,
} from "../settings/store";
import type {
	ChannelBinding,
	Env,
	GitHubOperations,
	RepoName,
	UsageLedger,
} from "../types";
import { readSignedJson } from "../webhook-signature";
import { isDraftId, releaseDemoCard } from "./card";
import { discardReplacedReleaseDemo } from "./desk";
import { releaseDemoWords } from "./messages";
import {
	type ReleaseDemoRecord,
	type ReleaseDemoStore,
	releaseDemoStoreFor,
} from "./store";
import type { ReleaseDemoWebhook } from "./types";
import { parseReleaseDemoWebhook } from "./validate";

/** Where release-demo.yml posts its result. */
export const RELEASE_DEMOS_WEBHOOK_PATH = "/webhooks/release-demos";

/** The header release-demo.yml signs its body in, as `sha256=<hex>`. */
export const RELEASE_DEMO_SIGNATURE_HEADER = "X-Release-Demo-Signature";

/** The tool group whose being off in a channel keeps the demo cards of its repo from it. */
export const RELEASE_DEMOS_GROUP: ToolGroup = "release_demos";

/** Posts what the webhook has to say to the chat platforms. */
export interface ReleaseDemoPoster {
	/**
	 * Posts `card` at the top level of `channel`, outside of any thread (`ChatIngress.postToChannel`).
	 *
	 * @returns The thread ID of the replies to the card.
	 */
	postCard(channel: ChatChannel, card: CardElement): Promise<string>;
	/** Posts `card` in the thread `threadId`, such as a remade draft's in its predecessor's thread. */
	postCardInThread(threadId: string, card: CardElement): Promise<void>;
	/** Posts Markdown in the thread `threadId`. */
	post(threadId: string, markdown: string): Promise<void>;
}

/** What the webhook reaches outside of D1: GitHub as the App, and the chat platforms. */
export interface ReleaseDemosWebhookConnections {
	github: Pick<GitHubOperations, "dispatchWorkflow">;
	poster: ReleaseDemoPoster;
}

/** Where the webhook reads and records, all in D1 by default (see {@link d1ReleaseDemosWebhookStores}). */
export interface ReleaseDemosWebhookStores {
	channels: Pick<ChannelBindingStore, "load">;
	settings: Pick<SettingsStore, "disabledTools" | "channelDisabledTools">;
	demos: ReleaseDemoStore;
	ledger: UsageLedger;
}

/** Returns the {@link ReleaseDemosWebhookStores} over the Worker's D1. */
export function d1ReleaseDemosWebhookStores(
	env: Env,
): ReleaseDemosWebhookStores {
	return {
		channels: channelBindingsFor(env),
		settings: settingsStoreFor(env),
		demos: releaseDemoStoreFor(env),
		ledger: usageLedgerFor(env),
	};
}

/** What the webhook did with a body, as its 200 answers it. */
type Handled =
	| "posted"
	| "ignored"
	| "published"
	| "reopened"
	| "discarded"
	| "logged";

const REPO = /^[^/\s]+\/[^/\s]+$/;

/**
 * The receiver of release-demo.yml's webhook, `POST /webhooks/release-demos`.
 *
 * It checks `X-Release-Demo-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed with AGENT_WEBHOOK_SECRET>`,
 * then the body against release-demo-webhook.schema.json, and handles it by `kind`:
 *
 * - `drafted` with no `previous_draft_id`: the draft's card ({@link releaseDemoCard}) is posted at the top level of
 *   the first channel bound to `repo` (in the order bound, compared case-insensitively) that has not turned the
 *   `release_demos` tool group off, in that channel's language, and recorded as `drafted`. With no such channel it
 *   is ignored.
 * - `drafted` remaking a recorded draft: the new card is posted in the predecessor's thread, in its channel, and
 *   recorded; the predecessor moves from `regenerating` to `discarding`, and release-demo.yml is dispatched to
 *   delete it ({@link discardReplacedReleaseDemo}).
 * - `published`: the `publishing` draft becomes `published` with the public URLs, which are posted in its thread.
 * - `discarded`: the `discarding` draft becomes `discarded`; nothing is posted, as its card already says so.
 * - `no_changes` or `failed` of a remake: the predecessor is `drafted` again, and why is posted in its thread.
 * - `failed` of a publish or a discard: the draft is `drafted` again, and why is posted in its thread.
 * - Anything else (a release with nothing to show, a first draft that failed, a draft the agent does not know) is
 *   only logged: no card waits on it.
 *
 * Responses, all JSON: 200 `{ status }` naming what was done; 401 for a missing or wrong signature; 400 for a body
 * that is not JSON, does not match the schema (with the violations in `errors`), has a `repo` that is not
 * `owner/name` or a draft id that is not 32 hex digits; 500 when `AGENT_WEBHOOK_SECRET` is unset, or D1, the
 * bindings or the chat platform failed before anything was recorded (release-demo.yml then retries).
 *
 * The body's `usage`, when there is one, is appended to `llm_usage` as a `release-demo` row of `repo` and `run_id`
 * just before each 200 and only then, so that a retry after another answer does not count the run twice.
 *
 * Mount it on the Worker's app with `app.route("/", releaseDemosWebhook(connect))`.
 *
 * @param connect Returns the GitHub client and the poster for the Worker's environment.
 * @param storesFor Returns where the webhook reads and records; defaults to D1 ({@link d1ReleaseDemosWebhookStores}).
 */
export function releaseDemosWebhook(
	connect: (env: Env) => ReleaseDemosWebhookConnections,
	storesFor: (
		env: Env,
	) => ReleaseDemosWebhookStores = d1ReleaseDemosWebhookStores,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();

	app.post(RELEASE_DEMOS_WEBHOOK_PATH, async (c) => {
		const secret = c.env.AGENT_WEBHOOK_SECRET ?? "";
		// HMAC accepts an empty key, so an unset secret would let anyone who knows that sign requests.
		if (secret === "") {
			console.error(
				"AGENT_WEBHOOK_SECRET is not set; refusing release-demo webhooks",
			);
			return c.json(
				{ error: "the release demos webhook is not configured" },
				500,
			);
		}
		const body = await readSignedJson({
			request: c.req.raw,
			secret,
			header: RELEASE_DEMO_SIGNATURE_HEADER,
		});
		if (!body.ok) {
			return c.json({ error: body.error }, body.status);
		}
		const result = parseReleaseDemoWebhook(body.value);
		if (!result.ok) {
			return c.json(
				{
					error: "the body does not match release-demo-webhook.schema.json",
					errors: result.errors,
				},
				400,
			);
		}
		const webhook = result.webhook;
		if (!REPO.test(webhook.repo)) {
			return c.json(
				{ error: `repo ${JSON.stringify(webhook.repo)} is not owner/name` },
				400,
			);
		}
		for (const id of [webhook.draft_id, webhook.previous_draft_id]) {
			if (id !== "" && !isDraftId(id)) {
				return c.json(
					{ error: `draft id ${JSON.stringify(id)} is not 32 hex digits` },
					400,
				);
			}
		}
		const repo = webhook.repo as RepoName;
		const stores = storesFor(c.env);
		let status: Handled;
		try {
			status = await handle({
				webhook,
				repo,
				stores,
				connections: connect(c.env),
			});
		} catch (error) {
			console.error(
				`release demo of ${repo} (${webhook.kind}, ${webhook.run_url}) could not be handled`,
				error,
			);
			return c.json({ error: "the release demo could not be handled" }, 500);
		}
		if (webhook.usage !== null) {
			const usage = workflowUsage(webhook.usage, {
				source: "release-demo",
				threadId: null,
				repo,
				issueNumber: null,
				runId: webhook.run_id,
			});
			if (usage !== null) {
				await stores.ledger.record(usage);
			}
		}
		return c.json({ status });
	});

	return app;
}

async function handle(input: {
	webhook: ReleaseDemoWebhook;
	repo: RepoName;
	stores: ReleaseDemosWebhookStores;
	connections: ReleaseDemosWebhookConnections;
}): Promise<Handled> {
	const { webhook, repo, stores, connections } = input;
	const { demos } = stores;
	const label = `release demo of ${repo} (${webhook.run_url})`;
	const previous =
		webhook.mode === "draft" && webhook.previous_draft_id !== ""
			? await demos.find(webhook.previous_draft_id)
			: null;

	switch (webhook.kind) {
		case "drafted": {
			if (previous !== null) {
				await postRemade({ webhook, repo, previous, stores, connections });
				return "posted";
			}
			return postFirstDraft({ webhook, repo, stores, connections });
		}
		case "published": {
			const demo = await demos.published(webhook.draft_id, webhook.urls);
			if (demo === null) {
				console.warn(
					`${label}: published the draft ${webhook.draft_id}, which is not publishing here`,
				);
				return "logged";
			}
			await tellThread(
				connections.poster,
				demo,
				releaseDemoWords(await localeOf(stores, demo)).published(
					webhook.urls.video,
				),
			);
			return "published";
		}
		case "discarded": {
			const demo = await demos.discarded(webhook.draft_id);
			if (demo === null) {
				console.info(
					`${label}: discarded the draft ${webhook.draft_id}, which is not discarding here`,
				);
				return "logged";
			}
			return "discarded";
		}
		case "no_changes": {
			if (previous === null) {
				console.info(`${label}: no changes people would notice; no demo`);
				return "logged";
			}
			const demo = await demos.reopen(previous.draftId, "regenerating");
			if (demo === null) {
				return "logged";
			}
			await tellThread(
				connections.poster,
				demo,
				releaseDemoWords(await localeOf(stores, demo)).remakeNoChanges(
					webhook.run_url,
				),
			);
			return "reopened";
		}
		case "failed":
			return reopenFailed({ webhook, previous, stores, connections, label });
	}
}

/** Posts a first draft's card to the repo's channel and records it. */
async function postFirstDraft(input: {
	webhook: ReleaseDemoWebhook;
	repo: RepoName;
	stores: ReleaseDemosWebhookStores;
	connections: ReleaseDemosWebhookConnections;
}): Promise<Handled> {
	const { webhook, repo, stores } = input;
	const bound = (await stores.channels.load()).channels.filter(
		(binding) => binding.repo.toLowerCase() === repo.toLowerCase(),
	);
	const [channel] = await channelsWithGroupOn(
		stores.settings,
		bound,
		RELEASE_DEMOS_GROUP,
	);
	if (channel === undefined) {
		console.info(
			`release demo of ${repo}: no channel takes it, the draft ${webhook.draft_id} is ignored`,
		);
		return "ignored";
	}
	const at: ChatChannel = {
		platform: channel.platform,
		channelId: channel.channelId,
	};
	const locale = localeOfBinding(channel);
	const draft = newDraft(webhook, repo, null);
	// The card shows the draft as recorded, which the record cannot be until the card's thread is known.
	const threadId = await input.connections.poster.postCard(
		at,
		releaseDemoCard(unrecorded(draft, at, ""), locale),
	);
	await stores.demos.record({ ...draft, channel: at, threadId });
	return "posted";
}

/**
 * Posts a remade draft's card in its predecessor's thread, records it, and has the predecessor deleted. A
 * predecessor that is no longer `regenerating` (discarded meanwhile, say) is left as it is.
 */
async function postRemade(input: {
	webhook: ReleaseDemoWebhook;
	repo: RepoName;
	previous: ReleaseDemoRecord;
	stores: ReleaseDemosWebhookStores;
	connections: ReleaseDemosWebhookConnections;
}): Promise<void> {
	const { webhook, repo, previous, stores, connections } = input;
	const { demos } = stores;
	const locale = await localeOf(stores, previous);
	const draft = newDraft(webhook, repo, previous.draftId);
	const words = releaseDemoWords(locale);
	await connections.poster.postCardInThread(
		previous.threadId,
		releaseDemoCard(
			unrecorded(draft, previous.channel, previous.threadId),
			locale,
		),
	);
	await demos.record({
		...draft,
		channel: previous.channel,
		threadId: previous.threadId,
	});
	const replaced =
		previous.decidedBy === null
			? null
			: await demos.decide({
					draftId: previous.draftId,
					from: ["regenerating"],
					to: "discarding",
					decidedBy: previous.decidedBy,
				});
	if (replaced === null) {
		console.info(
			`the draft ${previous.draftId} was remade as ${draft.draftId} but is no longer regenerating; it is left as it is`,
		);
		return;
	}
	await tellThread(connections.poster, previous, words.remade);
	await discardReplacedReleaseDemo(connections.github, replaced, locale);
}

/** Puts a draft back where it was before a remake, a publish or a discard that failed, and says why. */
async function reopenFailed(input: {
	webhook: ReleaseDemoWebhook;
	previous: ReleaseDemoRecord | null;
	stores: ReleaseDemosWebhookStores;
	connections: ReleaseDemosWebhookConnections;
	label: string;
}): Promise<Handled> {
	const { webhook, previous, stores, connections, label } = input;
	console.warn(`${label}: failed in mode ${webhook.mode}: ${webhook.error}`);
	const at =
		webhook.mode === "draft"
			? previous === null
				? null
				: { draftId: previous.draftId, from: "regenerating" as const }
			: {
					draftId: webhook.draft_id,
					from:
						webhook.mode === "publish"
							? ("publishing" as const)
							: ("discarding" as const),
				};
	if (at === null || at.draftId === "") {
		return "logged";
	}
	const demo = await stores.demos.reopen(at.draftId, at.from);
	if (demo === null) {
		return "logged";
	}
	const words = releaseDemoWords(await localeOf(stores, demo));
	const why =
		webhook.mode === "draft"
			? words.remakeFailed(webhook.error, webhook.run_url)
			: webhook.mode === "publish"
				? words.publishFailed(webhook.error, webhook.run_url)
				: words.discardFailed(webhook.error, webhook.run_url);
	await tellThread(connections.poster, demo, why);
	return "reopened";
}

/** What a `drafted` body records, before the card's channel and thread are known. */
function newDraft(
	webhook: ReleaseDemoWebhook,
	repo: RepoName,
	previousDraftId: string | null,
) {
	return {
		draftId: webhook.draft_id,
		repo,
		product: webhook.product,
		version: webhook.version,
		range: webhook.range,
		previousDraftId,
		urls: webhook.urls,
		// The schema has a script for every draft; an empty one only stands in should a run send none.
		script: webhook.script ?? { headline: "", scenes: [] },
		prs: webhook.prs,
		fallbacks: webhook.fallbacks,
		runUrl: webhook.run_url,
	};
}

/** The draft as its card shows it before it is recorded: `drafted`, answered by no one. */
function unrecorded(
	draft: ReturnType<typeof newDraft>,
	channel: ChatChannel,
	threadId: string,
): ReleaseDemoRecord {
	return {
		...draft,
		channel,
		threadId,
		status: "drafted",
		publishedUrls: null,
		createdAt: 0,
		decidedAt: null,
		decidedBy: null,
	};
}

/** Posts `markdown` in the draft's card thread; a failure is logged, as what it says is already recorded. */
async function tellThread(
	poster: ReleaseDemoPoster,
	demo: ReleaseDemoRecord,
	markdown: string,
): Promise<void> {
	try {
		await poster.post(demo.threadId, markdown);
	} catch (error) {
		console.warn(
			`could not post to the thread ${demo.threadId} of the draft ${demo.draftId}`,
			error,
		);
	}
}

/** The language of the channel the draft was posted to, as its binding names it. */
async function localeOf(
	stores: ReleaseDemosWebhookStores,
	demo: ReleaseDemoRecord,
): Promise<Locale> {
	try {
		const binding = (await stores.channels.load()).channels.find(
			(each) =>
				each.platform === demo.channel.platform &&
				each.channelId === demo.channel.channelId,
		);
		return binding === undefined ? DEFAULT_LOCALE : localeOfBinding(binding);
	} catch (error) {
		console.warn(
			`could not read the language of ${demo.channel.platform}:${demo.channel.channelId}`,
			error,
		);
		return DEFAULT_LOCALE;
	}
}

function localeOfBinding(binding: ChannelBinding): Locale {
	return binding.locale ?? DEFAULT_LOCALE;
}
