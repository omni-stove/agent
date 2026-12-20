import { dictionary } from "../i18n/locale";
import { type TimeZone, zoneLabel, zoneSuffix } from "../i18n/time-zone";
import type { SurveyAnswerType, SurveyStatus, SurveyVisibility } from "./types";

/** The parts of a time the words put together, e.g. for 「12/20（金）18:00」. */
export interface SurveyTimeParts {
	month: number;
	day: number;
	/** 0 for Sunday, as `Date.getUTCDay`. */
	weekday: number;
	/** `HH:MM`. */
	clock: string;
	zone: TimeZone;
}

const JA_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/**
 * The words of a question's cards, its answer modal, its reminders and its results, by the question's language. The
 * question, its options, people's names and answers are shown as written and are not here.
 *
 * @example
 *   surveyCardWords(survey.locale).confirmation.send;
 */
export const surveyCardWords = dictionary({
	ja: {
		time: ({ month, day, weekday, clock, zone }: SurveyTimeParts) =>
			`${month}/${day}（${JA_WEEKDAYS[weekday]}）${clock}${zoneSuffix(zone, "ja")}`,
		/** Joins names in a sentence. */
		list: (names: readonly string[]) => names.join("、"),
		people: (count: number) => `${count} 人`,
		answerTypes: {
			single: "1 つ選ぶ",
			multiple: "複数選べる",
			free_text: "自由記述",
		} satisfies Record<SurveyAnswerType, string>,
		visibility: {
			named: "名前つきで、回答をそのまま見せる",
			aggregate: "集計だけ（誰が何と答えたかは、頼んだ人にも見せない）",
		} satisfies Record<SurveyVisibility, string>,
		confirmation: {
			title: "この内容で質問を送る？",
			recipients: "宛先",
			group: (name: string, members: string) => `${name}（${members}）`,
			person: (name: string, username: string) => `${name}（${username}）`,
			channelMembers: (channel: string, members: string) =>
				`#${channel} にいる人（${members}）`,
			targets: (count: number) => `対象者は ${count} 人`,
			excluded: "外した人",
			question: "質問",
			answerType: "答え方",
			options: "選択肢",
			channel: "投稿先",
			deadline: "締め切り",
			visibility: "結果の見せ方",
			outsideChannel: (names: string) =>
				`⚠️ 投稿先のチャンネルにいない人がいる: ${names}\n投稿先を変えるか、この人たちを外すかを、このスレッドに返信して。決まるまで送れない。`,
			send: "送る",
			discard: "やめる",
			replyToFix:
				"直したいところは、このスレッドに返信して（例:「締め切りを金曜に」「佐藤さんを外して」）。名前はメンションにせず書いてよい。",
			ended: {
				superseded: "新しい内容に差し替えた。このカードからは送れない。",
				discarded: "やめた。誰にも送っていない。",
				sent: "送った。",
				failed: "送れなかった。",
			},
		},
		addition: {
			title: "この人たちを質問に加える？",
			people: "加える人",
			add: "加える",
			hint: "［加える］を押すと、質問カードの下でこの人たちにだけ知らせる。",
			added: "加えた。",
			closed: "この質問はもう回答を受け付けていないので、加えられない。",
		},
		question: {
			title: "質問",
			mentions: (mentions: string) => `${mentions} へ`,
			requester: (name: string) => `頼んだ人: ${name}`,
			deadline: (time: string) => `締め切り: ${time}`,
			answerType: (type: string) => `答え方: ${type}`,
			visibility: (visibility: string) => `結果: ${visibility}`,
			progress: (answered: number, total: number) =>
				`${total} 人中 ${answered} 人が回答`,
			answer: "回答する",
			answerHint: "［回答する］から答えて。締め切りまでは答え直せる。",
			ended: {
				closing: "締め切った。集計している。",
				closed: "締め切った。",
				cancelled: "取り消された。回答は受け付けていない。",
				failed: "送れなかった。回答は受け付けていない。",
			} satisfies Partial<Record<SurveyStatus, string>>,
		},
		notice: (requester: string, text: string) => `${requester} ${text}`,
		reminder: (mentions: string, question: string, time: string) =>
			`${mentions}\nまだ回答していない質問がある: 「${question}」\n締め切りは ${time}。上の質問の［回答する］から答えて。`,
		added: (mentions: string, question: string, time: string) =>
			`${mentions}\nこの質問の宛先に加わった: 「${question}」\n締め切りは ${time}。上の質問の［回答する］から答えて。`,
		results: {
			heading: (requester: string, question: string) =>
				`${requester} 「${question}」の集計`,
			progress: (answered: number, total: number) =>
				`${total} 人中 ${answered} 人が回答`,
			aggregateNote: "集計だけの質問なので、誰が何と答えたかは出さない。",
			option: (option: string, count: string) => `• ${option}: ${count}`,
			optionWithNames: (option: string, count: string, names: string) =>
				`• ${option}: ${count}（${names}）`,
			textAnswers: "回答",
			namedText: (name: string, text: string) => `• ${name}: ${text}`,
			text: (text: string) => `• ${text}`,
			noAnswers: "回答は無かった。",
			unanswered: (count: string, names: string) =>
				`答えていない人（${count}）: ${names}`,
			everyoneAnswered: "全員が答えた。",
			continued: "（続き）",
		},
		modal: {
			title: "回答する",
			submit: "送る",
			close: "閉じる",
			deadline: (time: string) => `締め切り: ${time}`,
			single: "1 つ選んで",
			multiple: "当てはまるものをすべて選んで",
			text: "回答",
			textPlaceholder: "自由に書いて",
			aggregateNote:
				"集計だけの質問。誰が何と答えたかは、頼んだ人にも見せない。",
			namedNote: "結果は名前つきで見せる。",
			previous: "前の回答が入っている。直して送ると上書きする。",
		},
		refusals: {
			noChoice: "選択肢から選んで",
			unknownChoice: "選択肢に無いものが選ばれた。モーダルを開き直して",
			blankText: "回答を書いて",
			tooLong: (max: number) => `${max} 文字以内で書いて`,
			optionsChanged: "質問の選択肢が変わった。モーダルを閉じて開き直して",
			notFound: "この質問は見つからない",
			notOpen: "この質問はもう回答を受け付けていない",
			notTarget: "この質問の宛先に入っていないので、回答できない",
			invalid: "この回答は質問に合わない。モーダルを開き直して",
			notRecorded: "回答を記録できなかった。もう一度試して",
		},
	},
	en: {
		time: ({ month, day, weekday, clock, zone }: SurveyTimeParts) =>
			`${EN_WEEKDAYS[weekday]}, ${EN_MONTHS[month - 1]} ${day}, ${clock} ${zoneLabel(zone)}`,
		list: (names: readonly string[]) => names.join(", "),
		people: (count: number) => (count === 1 ? "1 person" : `${count} people`),
		answerTypes: {
			single: "Choose one",
			multiple: "Choose any",
			free_text: "Free text",
		},
		visibility: {
			named: "With names: who answered what is shown",
			aggregate:
				"Counts only: who answered what is not shown, not even to the requester",
		},
		confirmation: {
			title: "Send this question?",
			recipients: "To",
			group: (name: string, members: string) => `${name} (${members})`,
			person: (name: string, username: string) => `${name} (${username})`,
			channelMembers: (channel: string, members: string) =>
				`People in #${channel} (${members})`,
			targets: (count: number) =>
				count === 1 ? "1 person is asked" : `${count} people are asked`,
			excluded: "Left out",
			question: "Question",
			answerType: "Answer",
			options: "Options",
			channel: "Posted in",
			deadline: "Deadline",
			visibility: "Results",
			outsideChannel: (names: string) =>
				`⚠️ Not in the channel it is posted in: ${names}\nReply in this thread to post it elsewhere or to leave them out. It cannot be sent until then.`,
			send: "Send",
			discard: "Cancel",
			replyToFix:
				'To change anything, reply in this thread (e.g. "make the deadline Friday", "leave out Sato"). Write names without mentioning them.',
			ended: {
				superseded:
					"Replaced by a newer version. It cannot be sent from this card.",
				discarded: "Cancelled. No one was asked.",
				sent: "Sent.",
				failed: "Could not be sent.",
			},
		},
		addition: {
			title: "Add these people to the question?",
			people: "To add",
			add: "Add",
			hint: "Pressing Add tells only these people, under the question card.",
			added: "Added.",
			closed: "This question no longer takes answers, so no one can be added.",
		},
		question: {
			title: "Question",
			mentions: (mentions: string) => `To ${mentions}`,
			requester: (name: string) => `Asked by ${name}`,
			deadline: (time: string) => `Deadline: ${time}`,
			answerType: (type: string) => `Answer: ${type}`,
			visibility: (visibility: string) => `Results: ${visibility}`,
			progress: (answered: number, total: number) =>
				`${answered} of ${total} answered`,
			answer: "Answer",
			answerHint:
				"Answer with the Answer button. You can change it until the deadline.",
			ended: {
				closing: "Closed. Counting the answers.",
				closed: "Closed.",
				cancelled: "Withdrawn. It takes no answers.",
				failed: "Could not be sent. It takes no answers.",
			},
		},
		notice: (requester: string, text: string) => `${requester} ${text}`,
		reminder: (mentions: string, question: string, time: string) =>
			`${mentions}\nYou have not answered yet: "${question}"\nThe deadline is ${time}. Answer with the Answer button above.`,
		added: (mentions: string, question: string, time: string) =>
			`${mentions}\nYou were added to this question: "${question}"\nThe deadline is ${time}. Answer with the Answer button above.`,
		results: {
			heading: (requester: string, question: string) =>
				`${requester} Results of "${question}"`,
			progress: (answered: number, total: number) =>
				`${answered} of ${total} answered`,
			aggregateNote:
				"This question shows counts only, so who answered what is not shown.",
			option: (option: string, count: string) => `• ${option}: ${count}`,
			optionWithNames: (option: string, count: string, names: string) =>
				`• ${option}: ${count} (${names})`,
			textAnswers: "Answers",
			namedText: (name: string, text: string) => `• ${name}: ${text}`,
			text: (text: string) => `• ${text}`,
			noAnswers: "No one answered.",
			unanswered: (count: string, names: string) =>
				`Not answered (${count}): ${names}`,
			everyoneAnswered: "Everyone answered.",
			continued: "(continued)",
		},
		modal: {
			title: "Answer",
			submit: "Submit",
			close: "Close",
			deadline: (time: string) => `Deadline: ${time}`,
			single: "Choose one",
			multiple: "Choose all that apply",
			text: "Answer",
			textPlaceholder: "Write your answer",
			aggregateNote:
				"Counts only: who answered what is not shown, not even to the requester.",
			namedNote: "The results show who answered what.",
			previous: "Your earlier answer is filled in. Submitting replaces it.",
		},
		refusals: {
			noChoice: "Choose an option",
			unknownChoice:
				"An option that is not offered was chosen. Open the form again",
			blankText: "Write an answer",
			tooLong: (max: number) => `Keep it within ${max} characters`,
			optionsChanged:
				"The question's options changed. Close the form and open it again",
			notFound: "This question was not found",
			notOpen: "This question no longer takes answers",
			notTarget: "You are not asked this question, so you cannot answer it",
			invalid: "This answer does not fit the question. Open the form again",
			notRecorded: "Your answer could not be recorded. Try again",
		},
	},
});
