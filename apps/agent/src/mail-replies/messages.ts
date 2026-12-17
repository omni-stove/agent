import { chatPlatform } from "../chat/platforms";
import { dictionary } from "../i18n/locale";
import type { ChatUser } from "../types";
import type { MailProvider } from "./types";

/**
 * Where a post sends its person to see a mail: the provider's web mail at `url`, or, when the provider has none
 * (`Mailbox.messageUrl` returned `null`), their mail app.
 */
export interface MailLink {
	provider: MailProvider;
	url: string | null;
}

// Where the person goes to see their mail of each provider. A Latin name is set off by spaces in Japanese text.
const JA_APPS: Record<MailProvider, string> = {
	gmail: " Gmail ",
	outlook: " Outlook ",
	imap: "メールソフト",
};

const EN_APPS: Record<MailProvider, string> = {
	gmail: "Gmail",
	outlook: "Outlook",
	imap: "your mail app",
};

const JA_OPEN_IN_APP = "メールソフトで開いてください。";
const EN_OPEN_IN_APP = "Please open it in your mail app.";

/** `Gmail: <url>`, or what tells the person to open it in their mail app. */
function jaWhere(link: MailLink): string {
	return link.url === null
		? JA_OPEN_IN_APP
		: `${JA_APPS[link.provider].trim()}: ${link.url}`;
}

function enWhere(link: MailLink): string {
	return link.url === null
		? EN_OPEN_IN_APP
		: `${EN_APPS[link.provider]}: ${link.url}`;
}

/** `Gmail で<verb>: <url>`, or `メールソフトで開いて<verb>。` without a URL. */
function jaGoAnd(link: MailLink, verb: string): string {
	return link.url === null
		? `メールソフトで開いて${verb}。`
		: `${JA_APPS[link.provider].trimStart()}で${verb}: ${link.url}`;
}

function enGoAnd(link: MailLink, verb: string): string {
	return link.url === null
		? `${verb} in your mail app.`
		: `${verb} in ${EN_APPS[link.provider]}: ${link.url}`;
}

/**
 * The words of what the replies post in chat, by the watch's or the thread's language. What comes from the mail (a
 * subject, the triage's summary, the checks) is passed in already made safe by {@link inlineText} or {@link blockText}.
 * Where the person is sent to see the mail is named by its provider; for Gmail the words are as they were before
 * other providers existed.
 *
 * @example
 *   mailReplyWords(job.locale).replyIn(job.provider);
 */
export const mailReplyWords = dictionary({
	ja: {
		announced: (subject: string, summary: string, link: MailLink) =>
			`**返信が要りそうなメールが届きました**: ${subject}\n${summary}\n${jaWhere(link)}`,
		followedUp: (subject: string, summary: string, link: MailLink) =>
			`**このメールの続きが届きました**: ${subject}\n${summary}\n${jaWhere(link)}`,
		followedUpElsewhere: (link: MailLink) =>
			`このメールの続きが届いたので、このスレッドのメールの下書きは作りません。${jaWhere(link)}`,
		started: (subject: string) =>
			`「${subject}」への返信の下書きを用意します。`,
		alreadyReplied:
			"このメールの最新は送信済みの返信なので、下書きは作りません。",
		replyIn: (provider: MailProvider) =>
			`この件は${JA_APPS[provider]}で直接返信してください。`,
		confidential: (mention: string, summary: string, link: MailLink) =>
			`${mention} 機密性が高いか、判断に迷うメールが届きました。公開チャンネルには出していません。repo も調べず、下書きも作りません。\n${summary}\n${jaWhere(link)}`,
		notInvestigated: (link: MailLink) =>
			`repo を調べられなかったので、下書きは作りませんでした。${jaGoAnd(link, "返信してください")}`,
		notInvestigatedBecause: (reason: string, link: MailLink) =>
			`repo を調べられなかったので（${reason}）、下書きは作りませんでした。${jaGoAnd(link, "返信してください")}`,
		drafted: (provider: MailProvider, url: string, checks: string[]) =>
			[
				`返信の下書きを${JA_APPS[provider]}に保存しました: ${url}`,
				...(checks.length === 0
					? ["送る前に、中身を確かめてください。"]
					: ["送る前に確かめること:", ...checks.map((check) => `- ${check}`)]),
			].join("\n"),
		draftFound: (provider: MailProvider, url: string) =>
			`返信の下書きは${JA_APPS[provider]}に保存してあります: ${url}\n送る前に、中身を確かめてください。`,
		failed: (link: MailLink) =>
			`メールの返信の用意を続けられませんでした。${jaGoAnd(link, "確かめてください")}`,
		unavailable: (mention: string, provider: MailProvider, watch: string) =>
			provider === "gmail"
				? `${mention} Gmail を読めないので、見張り「${watch}」のメールを確かめられません。Google との連携と、Gmail の読み取り・下書きの許可を確かめてください。読めるようになると、また見張ります。`
				: `${mention} メールボックスを読めないので、見張り「${watch}」のメールを確かめられません。${provider === "outlook" ? "Microsoft との連携と、メールの読み取り・下書きの許可" : "IMAP のサーバー・ユーザー名・パスワード"}を確かめてください。読めるようになると、また見張ります。`,
		digest: (watch: string, count: number) =>
			`**対応不要としたメール ${count} 件**（見張り「${watch}」）`,
		digestLine: (subject: string, link: MailLink) =>
			`- ${subject} ${link.url ?? JA_OPEN_IN_APP}`,
		digestRest: (count: number) => `ほか ${count} 件`,
		noSubject: "（件名なし）",
		unreadableSubject: "（件名を読めませんでした）",
	},
	en: {
		announced: (subject, summary, link) =>
			`**A mail that seems to need a reply came**: ${subject}\n${summary}\n${enWhere(link)}`,
		followedUp: (subject, summary, link) =>
			`**This mail got a follow-up**: ${subject}\n${summary}\n${enWhere(link)}`,
		followedUpElsewhere: (link) =>
			`A follow-up to this mail came, so no draft is made for the mail of this thread. ${enWhere(link)}`,
		started: (subject) => `Preparing a draft reply to "${subject}".`,
		alreadyReplied:
			"The latest mail of this thread is a reply already sent, so no draft is made.",
		replyIn: (provider) =>
			`Please reply to this one directly in ${EN_APPS[provider]}.`,
		confidential: (mention, summary, link) =>
			`${mention} A mail came that is confidential, or may be. It was not posted in the public channel; the repo was not asked and no draft is made.\n${summary}\n${enWhere(link)}`,
		notInvestigated: (link) =>
			`The repo could not be investigated, so no draft was made. ${enGoAnd(link, "Please reply")}`,
		notInvestigatedBecause: (reason, link) =>
			`The repo could not be investigated (${reason}), so no draft was made. ${enGoAnd(link, "Please reply")}`,
		drafted: (provider, url, checks) =>
			[
				`The draft reply is saved in ${EN_APPS[provider]}: ${url}`,
				...(checks.length === 0
					? ["Please check it before sending."]
					: ["Check before sending:", ...checks.map((check) => `- ${check}`)]),
			].join("\n"),
		draftFound: (provider, url) =>
			`The draft reply is saved in ${EN_APPS[provider]}: ${url}\nPlease check it before sending.`,
		failed: (link) =>
			`Preparing the reply to this mail could not go on. ${enGoAnd(link, "Please look at it")}`,
		unavailable: (mention, provider, watch) =>
			provider === "gmail"
				? `${mention} Gmail cannot be read, so the mail of the watch "${watch}" cannot be checked. Please check the Google link and its permissions to read mail and save drafts. The watch goes on once it can be read.`
				: `${mention} The mailbox cannot be read, so the mail of the watch "${watch}" cannot be checked. Please check ${provider === "outlook" ? "the Microsoft link and its permissions to read mail and save drafts" : "the IMAP server, user name and password"}. The watch goes on once it can be read.`,
		digest: (watch, count) =>
			`**${count} mail(s) found to need no reply** (watch "${watch}")`,
		digestLine: (subject, link) =>
			`- ${subject} ${link.url ?? EN_OPEN_IN_APP}`,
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
