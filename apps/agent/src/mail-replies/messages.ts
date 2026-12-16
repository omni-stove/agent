import { chatPlatform } from "../chat/platforms";
import { dictionary } from "../i18n/locale";
import type { ChatUser } from "../types";

/**
 * The words of what the replies post in chat, by the watch's or the thread's language. What comes from the mail (a
 * subject, the triage's summary, the checks) is passed in already made safe by {@link inlineText} or {@link blockText}.
 *
 * @example
 *   mailReplyWords(job.locale).replyInGmail;
 */
export const mailReplyWords = dictionary({
	ja: {
		announced: (subject: string, summary: string, link: string) =>
			`**返信が要りそうなメールが届きました**: ${subject}\n${summary}\nGmail: ${link}`,
		followedUp: (subject: string, summary: string, link: string) =>
			`**このメールの続きが届きました**: ${subject}\n${summary}\nGmail: ${link}`,
		followedUpElsewhere: (link: string) =>
			`このメールの続きが届いたので、このスレッドのメールの下書きは作りません。Gmail: ${link}`,
		started: (subject: string) =>
			`「${subject}」への返信の下書きを用意します。`,
		alreadyReplied:
			"このメールの最新は送信済みの返信なので、下書きは作りません。",
		replyInGmail: "この件は Gmail で直接返信してください。",
		confidential: (mention: string, summary: string, link: string) =>
			`${mention} 機密性が高いか、判断に迷うメールが届きました。公開チャンネルには出していません。repo も調べず、下書きも作りません。\n${summary}\nGmail: ${link}`,
		notInvestigated: (link: string) =>
			`repo を調べられなかったので、下書きは作りませんでした。Gmail で返信してください: ${link}`,
		notInvestigatedBecause: (reason: string, link: string) =>
			`repo を調べられなかったので（${reason}）、下書きは作りませんでした。Gmail で返信してください: ${link}`,
		drafted: (url: string, checks: string[]) =>
			[
				`返信の下書きを Gmail に保存しました: ${url}`,
				...(checks.length === 0
					? ["送る前に、中身を確かめてください。"]
					: ["送る前に確かめること:", ...checks.map((check) => `- ${check}`)]),
			].join("\n"),
		draftFound: (url: string) =>
			`返信の下書きは Gmail に保存してあります: ${url}\n送る前に、中身を確かめてください。`,
		failed: (link: string) =>
			`メールの返信の用意を続けられませんでした。Gmail で確かめてください: ${link}`,
		unavailable: (mention: string, query: string) =>
			`${mention} Gmail を読めないので、見張り「${query}」のメールを確かめられません。Google との連携と、Gmail の読み取り・下書きの許可を確かめてください。読めるようになると、また見張ります。`,
		digest: (query: string, count: number) =>
			`**対応不要としたメール ${count} 件**（見張り「${query}」）`,
		digestLine: (subject: string, link: string) => `- ${subject} ${link}`,
		digestRest: (count: number) => `ほか ${count} 件`,
		noSubject: "（件名なし）",
		unreadableSubject: "（件名を読めませんでした）",
	},
	en: {
		announced: (subject, summary, link) =>
			`**A mail that seems to need a reply came**: ${subject}\n${summary}\nGmail: ${link}`,
		followedUp: (subject, summary, link) =>
			`**This mail got a follow-up**: ${subject}\n${summary}\nGmail: ${link}`,
		followedUpElsewhere: (link) =>
			`A follow-up to this mail came, so no draft is made for the mail of this thread. Gmail: ${link}`,
		started: (subject) => `Preparing a draft reply to "${subject}".`,
		alreadyReplied:
			"The latest mail of this thread is a reply already sent, so no draft is made.",
		replyInGmail: "Please reply to this one directly in Gmail.",
		confidential: (mention, summary, link) =>
			`${mention} A mail came that is confidential, or may be. It was not posted in the public channel; the repo was not asked and no draft is made.\n${summary}\nGmail: ${link}`,
		notInvestigated: (link) =>
			`The repo could not be investigated, so no draft was made. Please reply in Gmail: ${link}`,
		notInvestigatedBecause: (reason, link) =>
			`The repo could not be investigated (${reason}), so no draft was made. Please reply in Gmail: ${link}`,
		drafted: (url, checks) =>
			[
				`The draft reply is saved in Gmail: ${url}`,
				...(checks.length === 0
					? ["Please check it before sending."]
					: ["Check before sending:", ...checks.map((check) => `- ${check}`)]),
			].join("\n"),
		draftFound: (url) =>
			`The draft reply is saved in Gmail: ${url}\nPlease check it before sending.`,
		failed: (link) =>
			`Preparing the reply to this mail could not go on. Please look at it in Gmail: ${link}`,
		unavailable: (mention, query) =>
			`${mention} Gmail cannot be read, so the mail of the watch "${query}" cannot be checked. Please check the Google link and its permissions to read mail and save drafts. The watch goes on once it can be read.`,
		digest: (query, count) =>
			`**${count} mail(s) found to need no reply** (watch "${query}")`,
		digestLine: (subject, link) => `- ${subject} ${link}`,
		digestRest: (count) => `and ${count} more`,
		noSubject: "(no subject)",
		unreadableSubject: "(the subject could not be read)",
	},
});

// Chat platforms read `<…>` as a mention, a channel or a link (Slack's `<!channel>` notifies everyone in it), Discord
// reads `@everyone`, and Markdown reads `[…](…)` as a link, so text written by whoever sent the mail cannot be posted
// as it is.
const MARKUP = /[<>[\]@]/g;
const MARKUP_REPLACEMENTS: Record<string, string> = {
	"<": "＜",
	">": "＞",
	"[": "［",
	"]": "］",
	"@": "＠",
};

/** The most characters of a subject shown in a post. */
const MAX_INLINE_LENGTH = 200;

/** The most characters of a summary or a check shown in a post. */
const MAX_BLOCK_LENGTH = 1500;

/**
 * Returns `text` (a subject, written by whoever sent the mail) as one line safe to post: no mentions or links, no line
 * breaks, cut to {@link MAX_INLINE_LENGTH} characters.
 */
export function inlineText(text: string): string {
	return cut(neutralize(text).replace(/\s+/g, " ").trim(), MAX_INLINE_LENGTH);
}

/**
 * Returns `text` (a summary or a check the model wrote from the mail) as lines safe to post: no mentions or links, cut
 * to {@link MAX_BLOCK_LENGTH} characters.
 */
export function blockText(text: string): string {
	return cut(neutralize(text).trim(), MAX_BLOCK_LENGTH);
}

/**
 * Returns how a post mentions `user`, as their platform writes it; their bare ID, which notifies no one, on a platform
 * the agent no longer talks on.
 */
export function mentionOf(user: ChatUser): string {
	return chatPlatform(user.platform)?.mention(user.userId) ?? user.userId;
}

function neutralize(text: string): string {
	return text.replace(MARKUP, (mark) => MARKUP_REPLACEMENTS[mark] ?? mark);
}

function cut(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
