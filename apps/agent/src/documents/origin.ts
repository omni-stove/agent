import { platformOfThread } from "../chat/platforms";
import { dictionary, type Locale } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { knownName } from "../users/display-names";
import type { MarkdownBlock, MarkdownInline } from "./markdown";
import type { DocumentOrigin } from "./types";

/** Whether the agent made the document or added to one that was there. */
export type DocumentWrite = "created" | "appended";

const originWords = dictionary({
	ja: {
		write: { created: "agent が作成", appended: "agent が追記" },
		requester: (name: string) => `依頼: ${name}`,
		thread: "元スレッド",
	},
	en: {
		write: { created: "Created by agent", appended: "Added by agent" },
		requester: (name: string) => `Requested by ${name}`,
		thread: "Original thread",
	},
});

const SEPARATOR = " · ";

/**
 * Returns the {@link DocumentOrigin} of what a conversation tool writes: the requester's name as the agent knows it
 * (`knownName`) and the permalink of the tool's thread.
 *
 * @param context The tool's `ToolContext`; without `env.DB` (as in tests) the name is left unknown.
 */
export async function documentOriginOf(context: {
	env?: Pick<Env, "DB">;
	threadId: string;
	user: ChatUser;
}): Promise<DocumentOrigin> {
	return {
		requesterName:
			context.env?.DB === undefined
				? null
				: await knownName(context.env.DB, context.user),
		threadUrl: threadUrlOf(context.threadId),
	};
}

/** Returns the permalink of the Chat SDK thread `threadId`, or `null` when no platform can link it. */
export function threadUrlOf(threadId: string): string | null {
	return platformOfThread(threadId)?.parseThreadId(threadId)?.url ?? null;
}

/**
 * Returns the name a document's origin line gives the requester: `origin.requesterName`, else `fallback` (what the
 * writer knows of them, such as their Google address), else their platform and ID.
 */
export function requesterLabel(
	origin: DocumentOrigin,
	requester: ChatUser,
	fallback: string | null = null,
): string {
	return (
		nonEmpty(origin.requesterName) ??
		nonEmpty(fallback) ??
		`${requester.platform} ${requester.userId}`
	);
}

/**
 * Returns the origin line as an italic paragraph whose last part links to the thread, for the writers that put it
 * at the head of what they write into a document's body (Notion pages, Google Docs).
 *
 * @param requester From {@link requesterLabel}.
 */
export function originBlock(
	write: DocumentWrite,
	origin: DocumentOrigin,
	requester: string,
	locale: Locale,
): MarkdownBlock {
	const words = originWords(locale);
	const head = [words.write[write], words.requester(requester)].join(
		SEPARATOR,
	);
	const children: MarkdownInline[] =
		origin.threadUrl === null
			? [{ type: "text", text: head }]
			: [
					{ type: "text", text: `${head}${SEPARATOR}` },
					{
						type: "link",
						url: origin.threadUrl,
						children: [{ type: "text", text: words.thread }],
					},
				];
	return { type: "paragraph", content: [{ type: "italic", children }] };
}

/**
 * Returns the origin line as plain text with the thread's link written out, for a file whose body has no place for
 * it (Google Sheets and Slides, where it goes into the Drive description).
 *
 * @param requester From {@link requesterLabel}.
 */
export function originText(
	write: DocumentWrite,
	origin: DocumentOrigin,
	requester: string,
	locale: Locale,
): string {
	const words = originWords(locale);
	return [
		words.write[write],
		words.requester(requester),
		...(origin.threadUrl === null
			? []
			: [`${words.thread}: ${origin.threadUrl}`]),
	].join(SEPARATOR);
}

function nonEmpty(value: string | null): string | null {
	const trimmed = value?.trim() ?? "";
	return trimmed === "" ? null : trimmed;
}
