import type { Locale, LocaleSource } from "../i18n/locale";
import {
	SENTRY_SLUG,
	SentryApi,
	SentryApiError,
	sentryFailureReason,
} from "../sentry/api";
import type { ChatUser } from "../types";
import { type ReferenceWords, referenceWords } from "./messages";
import {
	ReferenceReadError,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

const ISSUE_ID = /^\d{1,20}$/;
const ORG_ISSUE_PATH = /^\/issues\/([^/]+)(?:\/|$)/;
const ORGANIZATIONS_ISSUE_PATH =
	/^\/organizations\/([^/]+)\/issues\/([^/]+)(?:\/|$)/;

// A tag named `user` carries the user's ID, email, username or IP (`email:…`), and `user.*` tags each of them.
const PERSONAL_TAG = /^(?:user|user\..+|ip|client_ip)$/;

/** Sentry's issue (group), as far as it is read here. */
interface SentryIssue {
	id: string;
	shortId?: string;
	title?: string;
	culprit?: string;
	permalink?: string;
	level?: string;
	status?: string;
	/** Events, as a decimal string. */
	count?: string | number;
	userCount?: number;
	firstSeen?: string | null;
	lastSeen?: string | null;
	project?: { slug?: string };
}

interface SentryFrame {
	filename?: string | null;
	absPath?: string | null;
	module?: string | null;
	function?: string | null;
	lineNo?: number | null;
	colNo?: number | null;
	inApp?: boolean | null;
	/** `[lineNo, source]` pairs around the frame's line. */
	context?: [number, string][] | null;
}

interface SentryException {
	type?: string | null;
	value?: string | null;
	module?: string | null;
	mechanism?: { type?: string; handled?: boolean } | null;
	stacktrace?: { frames?: SentryFrame[] | null } | null;
}

/** Sentry's event, as far as it is read here; `user`, `request`, `breadcrumbs` and `contexts` are never read. */
interface SentryEvent {
	eventID?: string;
	title?: string;
	message?: string | null;
	platform?: string;
	dateCreated?: string;
	release?: { version?: string } | null;
	tags?: { key?: string; value?: string }[];
	entries?: { type?: string; data?: unknown }[];
}

/**
 * Reads a Sentry issue from its link (`https://<org>.sentry.io/issues/<id>/` or
 * `https://sentry.io/organizations/<org>/issues/<id>/`) with `SENTRY_TOKEN`.
 *
 * Whatever the token can see is read: whether the requester can open the issue in Sentry is not checked. The
 * snapshot is Markdown (`text/markdown`): the issue's title, events, affected users and first and last seen,
 * then its latest event's exceptions with their stack traces, its tags and its release. What names a person
 * (the event's `user`, `request`, `breadcrumbs` and `contexts`, and the `user…` and IP tags) is left out.
 *
 * @feature fetch_reference
 */
export class SentryReferenceReader implements SourceReader {
	readonly #api: SentryApi;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is `SENTRY_TOKEN`; empty or unset, links are still taken and refused as not set up.
	 *   `fetch` defaults to the global one; tests pass a fake Sentry API. `locale` is the language of the reasons
	 *   it throws and of the snapshot's title and headings.
	 */
	constructor(deps: {
		token: string | undefined;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#api = new SentryApi({ token: deps.token, fetch: deps.fetch });
		this.#locale = deps.locale;
	}

	get sourceName(): string {
		return referenceWords(this.#locale()).sentry.sourceName;
	}

	/** Returns whether `url` is on sentry.io, so that a link that is not an issue's is refused with a reason. */
	handles(url: URL): boolean {
		return (
			url.protocol === "https:" &&
			(url.hostname === "sentry.io" || url.hostname.endsWith(".sentry.io"))
		);
	}

	/**
	 * Reads the issue the link names and its latest event.
	 *
	 * @throws {ReferenceReadError} When the link does not name an issue, `SENTRY_TOKEN` is not set, the token
	 *   cannot see the issue or it does not exist, or Sentry refuses or fails. An issue whose events have all
	 *   expired is still read, without the event.
	 */
	async read(url: string, _requester: ChatUser): Promise<ReferenceSnapshot> {
		const locale = this.#locale();
		const words = referenceWords(locale);
		const { org, issueId } = parseSentryIssueUrl(url, locale);
		const base = `organizations/${encodeURIComponent(org)}/issues/${encodeURIComponent(issueId)}/`;
		let issue: SentryIssue;
		try {
			issue = await this.#api.get<SentryIssue>(base);
		} catch (error) {
			throw toReadError(error, locale);
		}
		let event: SentryEvent | null;
		try {
			event = await this.#api.get<SentryEvent>(`${base}events/latest/`);
		} catch (error) {
			if (!(error instanceof SentryApiError && error.failure === "notFound")) {
				throw toReadError(error, locale);
			}
			event = null;
		}
		const title = issue.title?.trim() || words.untitled;
		return {
			title: `Sentry ${issue.shortId ?? issueId}: ${title}`,
			url: url.trim(),
			contentType: "text/markdown",
			body: renderIssue(issue, event, title, words),
		};
	}
}

/**
 * Returns the organization slug and the numeric issue ID a Sentry issue link names. Anything after the ID (an
 * event, a tab, the query) is ignored.
 *
 * @param locale The language of the error's reason.
 * @throws {ReferenceReadError} If `url` is not `https://<org>.sentry.io/issues/<id>/…` or
 *   `https://sentry.io/organizations/<org>/issues/<id>/…`.
 */
export function parseSentryIssueUrl(
	url: string,
	locale: Locale,
): {
	org: string;
	issueId: string;
} {
	const words = referenceWords(locale);
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(words.notUrl(url));
	}
	let org: string | undefined;
	let issueId: string | undefined;
	if (parsed.protocol === "https:" && parsed.hostname === "sentry.io") {
		const match = ORGANIZATIONS_ISSUE_PATH.exec(parsed.pathname);
		org = match?.[1];
		issueId = match?.[2];
	} else if (
		parsed.protocol === "https:" &&
		parsed.hostname.endsWith(".sentry.io")
	) {
		const label = parsed.hostname.slice(0, -".sentry.io".length);
		const match = ORG_ISSUE_PATH.exec(parsed.pathname);
		org = label.includes(".") ? undefined : label;
		issueId = match?.[1];
	}
	if (
		org === undefined ||
		issueId === undefined ||
		!SENTRY_SLUG.test(org) ||
		!ISSUE_ID.test(issueId)
	) {
		throw new ReferenceReadError(words.sentry.unsupportedUrl);
	}
	return { org, issueId };
}

function toReadError(error: unknown, locale: Locale): unknown {
	if (!(error instanceof SentryApiError)) {
		return error;
	}
	const words = referenceWords(locale).sentry;
	switch (error.failure) {
		case "notFound":
			return new ReferenceReadError(words.notFound);
		case "forbidden":
			return new ReferenceReadError(words.forbidden);
		case "notConfigured":
			return new ReferenceReadError(sentryFailureReason(error, locale));
		case "unauthorized":
			return new ReferenceReadError(
				words.checkToken(sentryFailureReason(error, locale)),
			);
		default:
			return new ReferenceReadError(
				words.tryLater(sentryFailureReason(error, locale)),
			);
	}
}

function renderIssue(
	issue: SentryIssue,
	event: SentryEvent | null,
	title: string,
	words: ReferenceWords,
): string {
	const label = words.sentry.snapshot;
	const lines = [`# ${oneLine(title)}`, ""];
	const facts: [string, unknown][] = [
		[label.link, issue.permalink],
		["ID", issue.shortId],
		["project", issue.project?.slug],
		["level", issue.level],
		[label.status, issue.status],
		[label.culprit, issue.culprit],
		[label.count, issue.count],
		[label.userCount, issue.userCount],
		[label.firstSeen, issue.firstSeen],
		[label.lastSeen, issue.lastSeen],
	];
	for (const [name, value] of facts) {
		if (value !== undefined && value !== null && value !== "") {
			lines.push(`- ${name}: ${oneLine(String(value))}`);
		}
	}
	lines.push("", `## ${label.latestEvent}`, "");
	if (event === null) {
		lines.push(label.noEvent);
		return `${lines.join("\n")}\n`;
	}
	const eventFacts: [string, unknown][] = [
		["event ID", event.eventID],
		[label.dateCreated, event.dateCreated],
		["platform", event.platform],
		["release", event.release?.version ?? tagValue(event, "release")],
		["environment", tagValue(event, "environment")],
	];
	for (const [name, value] of eventFacts) {
		if (value !== undefined && value !== null && value !== "") {
			lines.push(`- ${name}: ${oneLine(String(value))}`);
		}
	}

	const exceptions = exceptionsOf(event);
	if (exceptions.length > 0) {
		lines.push("", `### ${label.exceptions}`);
		// Sentry lists chained exceptions from the innermost cause to the one that was raised last.
		for (const exception of exceptions) {
			lines.push("", ...renderException(exception, words));
		}
	} else if (event.message) {
		lines.push("", `### ${label.message}`, "", fence(event.message));
	}

	const tags = (event.tags ?? []).filter(
		(tag): tag is { key: string; value: string } =>
			typeof tag.key === "string" &&
			typeof tag.value === "string" &&
			!PERSONAL_TAG.test(tag.key),
	);
	if (tags.length > 0) {
		lines.push("", "### tags", "");
		for (const tag of tags) {
			lines.push(`- ${oneLine(tag.key)}: ${oneLine(tag.value)}`);
		}
	}
	return `${lines.join("\n")}\n`;
}

function exceptionsOf(event: SentryEvent): SentryException[] {
	const entry = (event.entries ?? []).find(
		(candidate) => candidate.type === "exception",
	);
	const values = (entry?.data as { values?: unknown } | undefined)?.values;
	return Array.isArray(values) ? (values as SentryException[]) : [];
}

function renderException(
	exception: SentryException,
	words: ReferenceWords,
): string[] {
	const label = words.sentry.snapshot;
	const name = [exception.module, exception.type]
		.filter((part) => part)
		.join(".");
	const heading = `#### ${oneLine(name || label.exception)}`;
	const lines = [heading];
	if (exception.value) {
		lines.push("", fence(exception.value));
	}
	if (exception.mechanism?.handled === false) {
		lines.push("", label.unhandled);
	}
	const frames = exception.stacktrace?.frames ?? [];
	if (frames.length > 0) {
		lines.push(
			"",
			label.stackTrace,
			"",
			fence(frames.map(renderFrame).join("\n")),
		);
	}
	return lines;
}

function renderFrame(frame: SentryFrame): string {
	const file = frame.filename || frame.absPath || frame.module || "?";
	const position = [frame.lineNo, frame.colNo]
		.filter((part) => typeof part === "number")
		.join(":");
	const where = position === "" ? file : `${file}:${position}`;
	const line = `${frame.inApp ? "[app] " : ""}${where} in ${frame.function || "?"}`;
	const source = frame.context?.find(
		([lineNo]) => lineNo === frame.lineNo,
	)?.[1];
	return source === undefined || source.trim() === ""
		? line
		: `${line}\n    ${source.trim()}`;
}

function tagValue(event: SentryEvent, key: string): string | undefined {
	return event.tags?.find((tag) => tag.key === key)?.value;
}

/** Wraps `text` in a code fence longer than any run of backticks in it, so that it cannot close the fence. */
function fence(text: string): string {
	const longest = Math.max(
		2,
		...Array.from(text.matchAll(/`+/g), (match) => match[0].length),
	);
	const marker = "`".repeat(longest + 1);
	return `${marker}\n${text}\n${marker}`;
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}
