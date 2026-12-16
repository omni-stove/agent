import type { Locale } from "../../i18n/locale";
import type { ConversationTool, ToolContext } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { webPageWords } from "../../web-pages/messages";
import {
	newWebPageId,
	WEB_PAGE_ID,
	type WebPage,
	type WebPageStore,
	webPageKey,
} from "../../web-pages/store";
import {
	WEB_PAGE_MAX_HTML_BYTES,
	type WebPageWriteFailure,
	type WebPageWriterDeps,
	writeWebPage,
} from "../../web-pages/write";
import { ToolError } from "../errors";

/** What `web_page` does. */
export type WebPageOperation = "publish" | "update" | "list" | "withdraw";

const OPERATIONS: readonly WebPageOperation[] = [
	"publish",
	"update",
	"list",
	"withdraw",
];

/** The longest title of a page, in characters. */
export const WEB_PAGE_MAX_TITLE_LENGTH = 100;

/** The longest content the conversation model hands over for a page, in characters. */
export const WEB_PAGE_MAX_CONTENT_LENGTH = 30000;

/** The longest `presentation` and `changes`, in characters. */
export const WEB_PAGE_MAX_INSTRUCTION_LENGTH = 4000;

/**
 * The input of `web_page`, as the model sends it. `title` and `content` are read by `publish`, `presentation` by
 * `publish` alone, `page` by `update` and `withdraw`, `changes` by `update`, and `title` by `update` too, where one
 * left out keeps the page's.
 */
export interface WebPageInput {
	operation: WebPageOperation;
	title?: string;
	content?: string;
	presentation?: string;
	/** The page's URL or ID. */
	page?: string;
	changes?: string;
}

/** A page as `web_page` tells the model of it. */
export interface WebPageListing {
	id: string;
	title: string;
	url: string;
}

/** What `web_page` returns to the model: the text to post, and the pages it is about. */
export interface WebPageOutput {
	reply: string;
	pages: WebPageListing[];
}

/** The part of the `SNAPSHOTS` R2 bucket that `web_page` keeps the pages' HTML in. R2's bucket satisfies it. */
export interface WebPageBucket {
	put(
		key: string,
		value: string,
		options: { httpMetadata: { contentType: string } },
	): Promise<unknown>;
	get(key: string): Promise<{ text(): Promise<string> } | null>;
	delete(key: string): Promise<void>;
}

/** What {@link webPageTool} works with. */
export interface WebPageToolDeps {
	pages: WebPageStore;
	/** The `SNAPSHOTS` bucket, which the pages Worker serves `pages/<id>.html` of. */
	bucket: WebPageBucket;
	/** Who writes the HTML; its `onResponse` counts the writing model's tokens in the turn's usage. */
	writer: WebPageWriterDeps;
	/** Tells the agent's admins, who may change and withdraw anyone's page. */
	admins: AdminCheck;
	/** The pages Worker's origin (`https://pages.example.com`), which serves the page `id` at `<origin>/<id>`. */
	origin: string;
	/** Defaults to {@link newWebPageId}. */
	newId?: () => string;
}

/**
 * Builds the conversation tool `web_page`, which makes a single HTML page from what the thread gives and returns
 * an in-house URL to it. The conversation model gives only the title, what goes on the page and how it should look;
 * another model writes the HTML, told to add nothing the content does not say, to load nothing from elsewhere (inline
 * style and script only) and to fit a smartphone.
 *
 * - `publish` writes a new page and publishes it at a new URL; anyone in the thread may.
 * - `update` rewrites a page from its current HTML and what to change, at the same URL; only who made it and the
 *   agent's admins may.
 * - `list` lists the pages made in this thread that are up; anyone in the thread may.
 * - `withdraw` takes a page down and deletes its HTML, so its URL no longer opens; only who made it and the agent's
 *   admins may.
 *
 * Anyone in the company who has the URL can see a page, and the URL is random, so the reply says so. A page cut
 * off before its end, over {@link WEB_PAGE_MAX_HTML_BYTES}, or that would load something from elsewhere is not
 * published. Register it in the turn's `ToolRegistry`.
 *
 * @returns A tool whose output is the reply to post and the pages it is about.
 * @throws {ToolError} From `run`: when the input cannot be read for its operation, the title is over
 *   {@link WEB_PAGE_MAX_TITLE_LENGTH} characters, the content over {@link WEB_PAGE_MAX_CONTENT_LENGTH} or the
 *   presentation or changes over {@link WEB_PAGE_MAX_INSTRUCTION_LENGTH}, no page is up at the URL given, the user
 *   may not change the page, or the page could not be written or saved.
 * @feature web_page
 */
export function webPageTool(
	deps: WebPageToolDeps,
): ConversationTool<WebPageInput, WebPageOutput> {
	const origin = deps.origin.replace(/\/+$/, "");
	const env: WebPageToolDeps = { ...deps, origin };
	return {
		name: "web_page",
		description: [
			"Make a single web page from what the thread gives, published at a link anyone in the company can open; or rewrite, list or withdraw such pages.",
			"publish makes a new page, update rewrites one at the same link, list returns the pages made in this thread, withdraw takes one down.",
			"Another model writes the page from the title and content you give, adding nothing the content does not say.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"publish: make a new page; update: rewrite one; list: the pages made in this thread; withdraw: take one down.",
				},
				title: {
					type: "string",
					maxLength: WEB_PAGE_MAX_TITLE_LENGTH,
					description:
						"For publish: the page's title. For update: a new title, only when the user asks to change it.",
				},
				content: {
					type: "string",
					maxLength: WEB_PAGE_MAX_CONTENT_LENGTH,
					description:
						"For publish: everything that goes on the page, taken from the thread, with every fact, number, name and link it needs. Nothing else is put on it.",
				},
				presentation: {
					type: "string",
					maxLength: WEB_PAGE_MAX_INSTRUCTION_LENGTH,
					description:
						"For publish: how the page should look or be organized (a table, a timeline, tabs, colours), when the user says.",
				},
				page: {
					type: "string",
					description:
						"For update and withdraw: the page's link or ID, from the thread or list.",
				},
				changes: {
					type: "string",
					maxLength: WEB_PAGE_MAX_INSTRUCTION_LENGTH,
					description:
						"For update: what to change on the page, with any new content in full.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "publish":
					return publish(env, input, context);
				case "update":
					return update(env, input, context);
				case "list":
					return list(env, context);
				case "withdraw":
					return withdraw(env, input, context);
				default:
					throw new ToolError(
						webPageWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

const HTML_CONTENT_TYPE = "text/html; charset=utf-8";

async function publish(
	env: WebPageToolDeps,
	input: WebPageInput,
	{ locale, user, threadId }: ToolContext,
): Promise<WebPageOutput> {
	const words = webPageWords(locale);
	const title = requireTitle(input.title, locale);
	const content = requireText(
		input.content,
		WEB_PAGE_MAX_CONTENT_LENGTH,
		words.contentMissing,
		words.contentTooLong,
	);
	const presentation = optionalText(
		input.presentation,
		WEB_PAGE_MAX_INSTRUCTION_LENGTH,
		words.presentationTooLong,
	);
	const html = await written(
		env,
		{ title, content, presentation },
		locale,
	);
	const id = (env.newId ?? newWebPageId)();
	if (!WEB_PAGE_ID.test(id)) {
		throw new Error(`not a page ID to publish under: ${id}`);
	}
	await put(env, id, html, locale);
	let page: WebPage;
	try {
		page = await env.pages.create({ id, title, createdBy: user, threadId });
	} catch (error) {
		console.error(`web_page: could not record page ${id}`, error);
		// A page with no record could be neither listed nor withdrawn, so it is not left up.
		await env.bucket.delete(webPageKey(id)).catch((deleteError: unknown) => {
			console.error(
				`web_page: page ${id} is left in SNAPSHOTS without a record`,
				deleteError,
			);
		});
		throw new ToolError(words.storeFailed, { final: true });
	}
	const listing = listingOf(env, page);
	return {
		reply: words.published(page.title, listing.url),
		pages: [listing],
	};
}

async function update(
	env: WebPageToolDeps,
	input: WebPageInput,
	context: ToolContext,
): Promise<WebPageOutput> {
	const { locale } = context;
	const words = webPageWords(locale);
	const page = await requireChangeable(env, input.page, context);
	const title =
		optionalText(input.title, WEB_PAGE_MAX_TITLE_LENGTH, words.titleTooLong) ??
		page.title;
	const changes = requireText(
		input.changes,
		WEB_PAGE_MAX_INSTRUCTION_LENGTH,
		words.changesMissing,
		words.changesTooLong,
	);
	const current = await env.bucket.get(webPageKey(page.id));
	if (current === null) {
		throw new ToolError(words.htmlMissing, { final: true });
	}
	const html = await written(
		env,
		{ title, html: await current.text(), changes },
		locale,
	);
	await put(env, page.id, html, locale);
	const updated = await env.pages.update(page.id, title);
	if (updated === null) {
		// Withdrawn while it was being rewritten: the HTML just put would bring it back up.
		await env.bucket.delete(webPageKey(page.id)).catch((error: unknown) => {
			console.error(
				`web_page: withdrawn page ${page.id} is back in SNAPSHOTS`,
				error,
			);
		});
		throw new ToolError(words.notFound(listingOf(env, page).url), {
			final: true,
		});
	}
	const listing = listingOf(env, updated);
	return {
		reply: words.updated(updated.title, listing.url),
		pages: [listing],
	};
}

async function list(
	env: WebPageToolDeps,
	{ locale, threadId }: ToolContext,
): Promise<WebPageOutput> {
	const words = webPageWords(locale);
	const pages = (await env.pages.listInThread(threadId)).map((page) =>
		listingOf(env, page),
	);
	return {
		reply:
			pages.length === 0
				? words.none
				: [
						words.listed(pages.length),
						...pages.map((page) => words.listLine(page.title, page.url)),
					].join("\n"),
		pages,
	};
}

async function withdraw(
	env: WebPageToolDeps,
	input: WebPageInput,
	context: ToolContext,
): Promise<WebPageOutput> {
	const words = webPageWords(context.locale);
	const page = await requireChangeable(env, input.page, context);
	const listing = listingOf(env, page);
	// The HTML goes first: were the record marked first and the delete to fail, the page would stay up with no
	// way left to withdraw it.
	try {
		await env.bucket.delete(webPageKey(page.id));
	} catch (error) {
		console.error(`web_page: could not delete page ${page.id}`, error);
		throw new ToolError(words.storeFailed, { final: true });
	}
	if ((await env.pages.withdraw(page.id)) === null) {
		throw new ToolError(words.notFound(listing.url), { final: true });
	}
	return { reply: words.withdrawn(page.title, listing.url), pages: [listing] };
}

/**
 * Returns the page that `given` (its URL or ID) names, when it is up and `context.user` may change it: who made it or
 * an admin of the agent.
 *
 * @throws {ToolError} When `given` names no page that is up, or the user may not change it.
 */
async function requireChangeable(
	env: WebPageToolDeps,
	given: unknown,
	{ locale, user }: ToolContext,
): Promise<WebPage> {
	const words = webPageWords(locale);
	const text = typeof given === "string" ? given.trim() : "";
	if (text === "") {
		throw new ToolError(words.pageMissing);
	}
	const id = pageIdOf(env.origin, text);
	const page = id === null ? null : await env.pages.find(id);
	if (page === null || page.withdrawnAt !== null) {
		throw new ToolError(words.notFound(text));
	}
	const own =
		page.createdBy.platform === user.platform &&
		page.createdBy.userId === user.userId;
	if (!own && !(await env.admins(user))) {
		throw new ToolError(words.notAllowed, { final: true });
	}
	return page;
}

/** Returns the page ID that `text` names, as an ID or a URL on `origin`; `null` when it names none. */
function pageIdOf(origin: string, text: string): string | null {
	const prefix = `${origin}/`;
	const id = text.startsWith(prefix)
		? (text.slice(prefix.length).split(/[/?#]/, 1)[0] ?? "")
		: text;
	return WEB_PAGE_ID.test(id) ? id : null;
}

/** Has the page written, as {@link writeWebPage} does, and returns its HTML. */
async function written(
	env: WebPageToolDeps,
	request: Parameters<typeof writeWebPage>[1],
	locale: Locale,
): Promise<string> {
	const result = await writeWebPage(env.writer, request);
	if (!result.ok) {
		throw writeError(result.reason, locale);
	}
	return result.html;
}

function writeError(reason: WebPageWriteFailure, locale: Locale): ToolError {
	const words = webPageWords(locale);
	switch (reason) {
		case "failed":
			return new ToolError(words.failed, { final: true });
		case "refused":
			return new ToolError(words.refused, { final: true });
		// The model can put less on the page or call again, so these go back to it.
		case "truncated":
			return new ToolError(words.truncated);
		case "too_large":
			return new ToolError(
				words.tooLarge(Math.floor(WEB_PAGE_MAX_HTML_BYTES / 1024)),
			);
		case "external_load":
			return new ToolError(words.externalLoad);
	}
}

async function put(
	env: WebPageToolDeps,
	id: string,
	html: string,
	locale: Locale,
): Promise<void> {
	try {
		await env.bucket.put(webPageKey(id), html, {
			httpMetadata: { contentType: HTML_CONTENT_TYPE },
		});
	} catch (error) {
		console.error(`web_page: could not put page ${id}`, error);
		throw new ToolError(webPageWords(locale).storeFailed, { final: true });
	}
}

function listingOf(env: WebPageToolDeps, page: WebPage): WebPageListing {
	return { id: page.id, title: page.title, url: `${env.origin}/${page.id}` };
}

function requireTitle(value: unknown, locale: Locale): string {
	const words = webPageWords(locale);
	return requireText(
		value,
		WEB_PAGE_MAX_TITLE_LENGTH,
		words.titleMissing,
		words.titleTooLong,
	);
}

function requireText(
	value: unknown,
	max: number,
	missing: string,
	tooLong: (max: number) => string,
): string {
	const text = optionalText(value, max, tooLong);
	if (text === null) {
		throw new ToolError(missing);
	}
	return text;
}

/** Returns `value` trimmed; `null` when it is not a string or is blank. */
function optionalText(
	value: unknown,
	max: number,
	tooLong: (max: number) => string,
): string | null {
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		return null;
	}
	if (text.length > max) {
		throw new ToolError(tooLong(max));
	}
	return text;
}
