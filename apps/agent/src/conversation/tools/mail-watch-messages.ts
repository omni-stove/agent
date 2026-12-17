import { dictionary } from "../../i18n/locale";
import type { ConfidentialChannelRefusal } from "../../mail-replies/channels";
import type { MailProvider } from "../../mail-replies/types";

// Japanese text puts spaces around Latin names, so some values carry a leading or trailing space.
const JA_MAILBOXES: Record<MailProvider, string> = {
	gmail: "Gmail ",
	outlook: "Outlook ",
	imap: "IMAP のメールボックス",
};

const EN_MAILBOXES: Record<MailProvider, string> = {
	gmail: "Gmail",
	outlook: "Outlook",
	imap: "the IMAP mailbox",
};

const JA_DRAFTS: Record<MailProvider, string> = {
	gmail: " Gmail の下書き",
	outlook: " Outlook の下書き",
	imap: "メールボックスの下書きフォルダ",
};

const EN_DRAFTS: Record<MailProvider, string> = {
	gmail: "a Gmail draft",
	outlook: "an Outlook draft",
	imap: "a draft in the mailbox's drafts folder",
};

/** One watch as a line of `mail_watch` `list`. */
export interface MailWatchLine {
	id: number;
	/** Its criteria, as `describeCriteria` writes them. */
	criteria: string;
	/** The mention of who registered it. */
	owner: string;
	repo: string;
}

/**
 * The words of the conversation tool `mail_watch`: what it posts to the thread, and the reasons a call is refused.
 * What `set` posts tells everyone in the channel that the subject and summary of every matching email will be shown
 * to them there.
 *
 * @example
 *   mailWatchWords(locale).watched({ ...watch, matched: 3, channel: "<#C1>" });
 */
export const mailWatchWords = dictionary({
	ja: {
		operationInvalid: (value: string) =>
			`operation は set・list・remove・set_private_channel のどれかで指定してください: ${value}`,
		emptyCriteria:
			"見張る条件がありません。差出人（from）・宛先（to）・件名（subject）・フォルダ（folder）のどれかを指定してください",
		addressInvalid: (value: string) =>
			`${value} はメールアドレスでもドメインでもありません。from と to には tanaka@example.com か example.com の形で指定してください`,
		tooManyAddresses: (max: number) =>
			`from と to に指定できるアドレスとドメインは、それぞれ ${max} 個までです`,
		textTooLong: (field: "subject" | "folder", max: number) =>
			`${field} は ${max} 文字までにしてください`,
		criteriaTooBroad: (criteria: string) =>
			`「${criteria}」では受信箱のほとんどのメールに当たるので見張れません。宛先（to）・差出人（from）・件名（subject）・自分で作ったフォルダやラベル（folder）のどれかで絞ってください`,
		notSlack: "メールの見張りは Slack のチャンネルでだけ登録できます",
		noRepo:
			"このチャンネルには repo が紐付いていないので、メールの見張りを登録できません。先に管理者に repo を紐付けてもらってください",
		notPublic:
			"メールの見張りは、ワークスペースの公開チャンネル（社外と共有していないもの）でだけ登録できます",
		noConfidentialChannel:
			"機密のメールを出す非公開チャンネルがまだ登録されていないので、見張りを登録できません。agent の管理者に、mail_watch の set_private_channel で非公開チャンネルを登録するよう頼んでください",
		tooMany: (max: number) =>
			`メールの見張りは 1 人 ${max} 件までです。使っていないものを止めてから登録してください`,
		duplicate: (id: number) =>
			`同じ条件の見張りがこのチャンネルにもうあります（#${id}）`,
		watched: (input: {
			id: number;
			provider: MailProvider;
			criteria: string;
			matched: number;
			channel: string;
			repo: string;
		}) =>
			[
				`${JA_MAILBOXES[input.provider]}の見張りを登録しました（#${input.id}）: ${input.criteria}`,
				`この条件には直近 7 日で ${input.matched} 通のメールが当たりました。`,
				`これから届く、条件に合うメールの件名と要約は ${input.channel} に投稿され、このチャンネルの全員に見えます。`,
				`製品についての質問なら ${input.repo} のコードを調べ、返信を${JA_DRAFTS[input.provider]}に保存します（送りはしません）。機密のメールは、管理者が登録した非公開チャンネルにだけ出します。`,
			].join("\n"),
		none: "このチャンネルにメールの見張りはありません",
		listed: (count: number) =>
			`このチャンネルのメールの見張りは ${count} 件です`,
		listLine: (watch: MailWatchLine) =>
			`#${watch.id} ${watch.criteria}（登録: ${watch.owner}、repo: ${watch.repo}）`,
		watchIdMissing:
			"止める見張りの番号（watch_id）を指定してください。list で番号を確かめられます",
		watchNotFound: (id: number) =>
			`#${id} のメールの見張りは見つからないか、もう止まっています`,
		notOwner:
			"メールの見張りを止められるのは、登録した人と agent の管理者だけです",
		stopped: (id: number, criteria: string) =>
			`メールの見張りを止めました（#${id}）: ${criteria}`,
		channelMissing:
			"機密のメールを出す非公開チャンネルを、チャンネルのメンションか ID で指定してください",
		channelInvalid: (value: string) =>
			`チャンネルを読み取れませんでした: ${value}。チャンネルのメンションか ID で指定してください`,
		confidentialRefused: {
			public:
				"公開チャンネルには機密のメールを出せません。非公開チャンネルを指定してください",
			direct:
				"DM には機密のメールを出せません。非公開チャンネルを指定してください",
			notFound:
				"チャンネルが見つかりません。非公開チャンネルなら、先に agent をそのチャンネルに招待してください",
			notMember:
				"agent がそのチャンネルに入っていません。先に agent をチャンネルに招待してください",
			outside:
				"社外と共有しているチャンネルには機密のメールを出せません。社外と共有していない非公開チャンネルを指定してください",
			archived: "アーカイブされたチャンネルは登録できません",
			unknown:
				"チャンネルが非公開で社外と共有していないことを確かめられなかったので、登録しませんでした。しばらくしてからやり直してください",
		} satisfies Record<ConfidentialChannelRefusal, string>,
		confidentialSet: (channel: string) =>
			`機密のメールを出す非公開チャンネルを ${channel} にしました。機密のメールと、機密か迷うメールは、件名と要約をここにだけ出します`,
	},
	en: {
		operationInvalid: (value) =>
			`Give the operation as set, list, remove or set_private_channel: ${value}`,
		emptyCriteria:
			"Nothing to watch was given. Give a sender (from), a recipient (to), a subject (subject) or a folder (folder)",
		addressInvalid: (value) =>
			`${value} is neither an email address nor a domain. Give from and to as tanaka@example.com or example.com`,
		tooManyAddresses: (max) =>
			`Give up to ${max} addresses and domains in each of from and to`,
		textTooLong: (field, max) => `Keep ${field} to ${max} characters`,
		criteriaTooBroad: (criteria) =>
			`"${criteria}" would match most of the inbox, so it can't be watched. Narrow it by recipient (to), sender (from), subject (subject) or a folder or label you made (folder)`,
		notSlack: "Mail watches can only be set in Slack channels",
		noRepo:
			"No repository is bound to this channel, so a mail watch can't be set here. Ask an admin to bind one first",
		notPublic:
			"Mail watches can only be set in the workspace's public channels that aren't shared outside the company",
		noConfidentialChannel:
			"No private channel for confidential mail is set yet, so a mail watch can't be set. Ask an admin of the agent to set one with mail_watch's set_private_channel",
		tooMany: (max) =>
			`Each person can have up to ${max} mail watches. Stop one you no longer use first`,
		duplicate: (id) =>
			`This channel already has a mail watch with the same criteria (#${id})`,
		watched: (input) =>
			[
				`Set a mail watch on ${EN_MAILBOXES[input.provider]} (#${input.id}): ${input.criteria}`,
				`${input.matched} ${input.matched === 1 ? "email" : "emails"} matched these criteria in the last 7 days.`,
				`From now on, the subject and a summary of every matching email will be posted in ${input.channel}, where everyone in this channel can see them.`,
				`For questions about the product, I'll look into ${input.repo}'s code and save a reply as ${EN_DRAFTS[input.provider]} (nothing is sent). Confidential mail is only posted in the private channel the admins set.`,
			].join("\n"),
		none: "This channel has no mail watches",
		listed: (count) =>
			`This channel has ${count} mail ${count === 1 ? "watch" : "watches"}`,
		listLine: (watch) =>
			`#${watch.id} ${watch.criteria} (set by ${watch.owner}, repo: ${watch.repo})`,
		watchIdMissing:
			"Give the number of the watch to stop (watch_id). list shows the numbers",
		watchNotFound: (id) =>
			`Mail watch #${id} wasn't found, or it's already stopped`,
		notOwner:
			"Only the person who set a mail watch and the agent's admins can stop it",
		stopped: (id, criteria) => `Stopped the mail watch (#${id}): ${criteria}`,
		channelMissing:
			"Give the private channel for confidential mail as its mention or ID",
		channelInvalid: (value) =>
			`Couldn't read the channel: ${value}. Give it as its mention or ID`,
		confidentialRefused: {
			public:
				"Confidential mail can't go to a public channel. Give a private channel",
			direct: "Confidential mail can't go to a DM. Give a private channel",
			notFound:
				"The channel wasn't found. If it's private, invite the agent to it first",
			notMember: "The agent isn't in that channel. Invite the agent first",
			outside:
				"Confidential mail can't go to a channel shared outside the company. Give a private channel that isn't shared",
			archived: "An archived channel can't be set",
			unknown:
				"Couldn't confirm that the channel is private and not shared outside the company, so it wasn't set. Try again in a while",
		},
		confidentialSet: (channel) =>
			`Set ${channel} as the private channel for confidential mail. The subject and summary of confidential mail, and of mail that may be, will be posted only there`,
	},
});
