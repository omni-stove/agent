import { splitMessage } from "./split-message";

const API = "https://discord.com/api/v10";

/** The most characters Discord takes in a message's content. */
export const MAX_CONTENT = 2000;

// `discord:<guild>:<channel>` or `discord:<guild>:<channel>:<thread>`, as the Chat SDK's adapter writes them.
const THREAD_ID = /^discord:([^:]+):([^:]+)(?::([^:]+))?$/;

/**
 * Only mentions of users notify: what the model writes can hold `@everyone`, `@here` or a role's mention, which no
 * one asked the agent to send.
 */
const ALLOWED_MENTIONS = { parse: ["users"] };

/** A file to upload with a message, as the Chat SDK passes it. */
export interface DiscordUpload {
	data: Blob | ArrayBuffer | Uint8Array;
	filename: string;
	mimeType?: string;
}

/** A message the Discord API answered with, as far as it is read here. */
interface DiscordMessage {
	id: string;
	attachments?: unknown[];
}

/** A refused message; `partlyPosted` is true when earlier parts of the same text are already posted, so a resend would repeat them. */
export class PartlyPostedError extends Error {
	override readonly name = "PartlyPostedError";
	constructor(
		message: string,
		readonly partlyPosted: boolean,
	) {
		super(message);
	}
}

/**
 * Posts `text` to the Chat SDK thread `threadId` as is, in as many messages of at most {@link MAX_CONTENT}
 * characters as it takes (see {@link splitMessage}), one after another, with only users' mentions notifying.
 * `files` are uploaded with the first message.
 *
 * @returns The first message, as the Chat SDK's adapter returns a posted one.
 * @throws If `threadId` is not a Discord thread ID, or Discord refuses a message; those before it stay posted.
 */
export async function postDiscordText(
	botToken: string,
	threadId: string,
	text: string,
	files: readonly DiscordUpload[],
): Promise<{ id: string; threadId: string; raw: DiscordMessage }> {
	const match = THREAD_ID.exec(threadId);
	if (match === null) {
		throw new Error(`${threadId} is not a Discord thread`);
	}
	const [, , channelId, thread] = match;
	const url = `${API}/channels/${thread ?? channelId}/messages`;
	let first: DiscordMessage | null = null;
	for (const content of splitMessage(text, MAX_CONTENT)) {
		const payload = { content, allowed_mentions: ALLOWED_MENTIONS };
		const response = await fetch(
			url,
			first === null && files.length > 0
				? {
						method: "POST",
						headers: { Authorization: `Bot ${botToken}` },
						body: uploadForm(payload, files),
					}
				: {
						method: "POST",
						headers: {
							Authorization: `Bot ${botToken}`,
							"Content-Type": "application/json",
						},
						body: JSON.stringify(payload),
					},
		);
		if (!response.ok) {
			throw new PartlyPostedError(
				`Discord refused a message in ${threadId}: ${response.status} ${await response.text()}`,
				first !== null,
			);
		}
		const sent = (await response.json()) as DiscordMessage;
		first ??= sent;
	}
	if (first === null) {
		throw new Error(`nothing to post in ${threadId}`);
	}
	return { id: first.id, threadId, raw: first };
}

function uploadForm(payload: object, files: readonly DiscordUpload[]) {
	const form = new FormData();
	form.append(
		"payload_json",
		JSON.stringify({
			...payload,
			attachments: files.map(({ filename }, id) => ({ id, filename })),
		}),
	);
	files.forEach(({ data, filename, mimeType }, index) => {
		const blob =
			data instanceof Blob
				? data
				: new Blob([data as ArrayBuffer], {
						...(mimeType === undefined ? {} : { type: mimeType }),
					});
		form.append(`files[${index}]`, blob, filename);
	});
	return form;
}
