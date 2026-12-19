import type { ModalElement } from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import { additionCard, parseSurveyAction } from "./card";
import { surveyDeskWords, surveyOutcomeText } from "./desk-messages";
import {
	answerModal,
	answerRefusal,
	parseAnswerModalMetadata,
	readAnswerModal,
} from "./modal";
import type { SurveyStore } from "./store";
import type {
	SlackNameReader,
	Survey,
	SurveyDesk,
	SurveyOperationOutcome,
} from "./types";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleSurveyAction} uses: a question card's, and `openModal`,
 * which opens a modal with the press's trigger ID.
 */
export interface SurveyActionEvent extends QuestionActionEvent {
	openModal?: (modal: ModalElement) => Promise<unknown>;
}

/** What the buttons of a question's cards reach. */
export interface SurveyActionDeps {
	desk: Pick<SurveyDesk, "send" | "discard" | "add">;
	store: Pick<SurveyStore, "find" | "answers" | "targets">;
	/** Reads the names of the people a card adding them shows once they are added. */
	names: SlackNameReader;
	/** Whether questions are turned off where `survey` was asked or is posted (`surveysTurnedOff`). */
	turnedOff: (survey: Survey) => Promise<boolean>;
}

/**
 * Handles a press of a button on a question's cards; no model is involved, and nothing goes through a thread's Agent,
 * as the question card is outside the thread the question was asked in.
 *
 * - 回答する opens the answer modal (`answerModal`) at once, with the presser's earlier answer filled in, so that it
 *   opens before Slack's trigger ID expires (3 seconds): only D1 is read first. Anyone the question asks may press it,
 *   whether or not they have used the agent; whoever it does not ask, and a question that no longer takes answers,
 *   are told so instead.
 * - 送る and やめる on the confirmation card send or discard the question (`SurveyDesk.send`, `SurveyDesk.discard`),
 *   which rewrite the card; 送る sends nothing while questions are turned off where it was asked or is posted.
 * - 加える on the card adding people adds them (`SurveyDesk.add`) and rewrites that card as done.
 *
 * Whatever is refused is told only to the presser, in the question's language.
 *
 * @returns `false` if the action is not a button of a question's cards, so the caller can route it elsewhere.
 */
export async function handleSurveyAction(
	event: SurveyActionEvent,
	deps: SurveyActionDeps,
): Promise<boolean> {
	const payload = parseSurveyAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const tell = async (message: string) => {
		try {
			await event.thread.postEphemeral(event.user.userId, message, {
				fallbackToDM: false,
			});
		} catch (error) {
			console.warn(
				`could not tell ${event.user.userId} about a press on the survey ${payload.surveyId}`,
				error,
			);
		}
	};
	const platform = parsePlatform(event.adapter.name);
	if (platform !== "slack") {
		console.info(
			`a press on the survey ${payload.surveyId} came from ${event.adapter.name}; ignored`,
		);
		return true;
	}
	const user: ChatUser = { platform, userId: event.user.userId };
	const survey = await deps.store.find(payload.surveyId);
	if (survey === null) {
		await tell(surveyDeskWords(DEFAULT_LOCALE).notFound);
		return true;
	}
	const words = surveyDeskWords(survey.locale);
	switch (payload.kind) {
		case "answer":
			await openAnswer(event, deps, survey, user, tell);
			return true;
		case "send": {
			if (await turnedOff(deps, survey)) {
				await tell(words.turnedOff);
				return true;
			}
			const outcome = await deps.desk.send({ id: survey.id, by: user });
			await tellOutcome(outcome, survey.locale, tell);
			return true;
		}
		case "discard": {
			const outcome = await deps.desk.discard({ id: survey.id, by: user });
			await tellOutcome(outcome, survey.locale, tell);
			return true;
		}
		case "add": {
			const outcome = await deps.desk.add({
				id: survey.id,
				by: user,
				userIds: payload.userIds,
			});
			if (outcome.kind === "done") {
				await redrawAddition(event, deps, outcome.survey, payload.userIds);
			}
			await tellOutcome(outcome, survey.locale, tell);
			return true;
		}
	}
}

/**
 * Handles the submit of the answer modal (`SURVEY_ANSWER_MODAL`): records the answer through `deps.desk`, which
 * rewrites the question card's count.
 *
 * @returns The errors to show at the modal's field when the answer was not recorded, or `undefined` to close it.
 */
export async function submitSurveyAnswer(
	event: {
		privateMetadata?: string;
		values: Readonly<Record<string, string | undefined>>;
		raw?: unknown;
		user: { userId: string };
	},
	deps: {
		desk: Pick<SurveyDesk, "answer">;
		store: Pick<SurveyStore, "find">;
	},
): Promise<{ action: "errors"; errors: Record<string, string> } | undefined> {
	const metadata = parseAnswerModalMetadata(event.privateMetadata);
	if (metadata === null) {
		console.info("an answer modal without its question was submitted; ignored");
		return undefined;
	}
	const survey = await deps.store.find(metadata.surveyId);
	if (survey === null) {
		console.info(
			`an answer to the survey ${metadata.surveyId}, which is not recorded, was submitted; ignored`,
		);
		return undefined;
	}
	const read = readAnswerModal(survey, event);
	if (read.kind === "errors") {
		return { action: "errors", errors: read.errors };
	}
	const outcome = await deps.desk.answer({
		id: survey.id,
		by: { platform: "slack", userId: event.user.userId },
		answer: read.answer,
	});
	const errors = answerRefusal(outcome, survey, survey.locale);
	return errors === null ? undefined : { action: "errors", errors };
}

async function openAnswer(
	event: SurveyActionEvent,
	deps: SurveyActionDeps,
	survey: Survey,
	user: ChatUser,
	tell: (message: string) => Promise<void>,
): Promise<void> {
	const words = surveyDeskWords(survey.locale);
	if (survey.status !== "open") {
		await tell(words.answer("not_open"));
		return;
	}
	if (event.openModal === undefined) {
		await tell(words.noModal);
		return;
	}
	const [answers, targets] = await Promise.all([
		deps.store.answers(survey.id),
		deps.store.targets(survey.id),
	]);
	if (
		!targets.some(
			(target) => target.userId === user.userId && target.removedAt === null,
		)
	) {
		await tell(words.answer("not_target"));
		return;
	}
	const previous =
		answers.find((answer) => answer.userId === user.userId) ?? null;
	try {
		await event.openModal(answerModal({ survey, previous }));
	} catch (error) {
		const code =
			(error as { data?: { error?: string } } | null)?.data?.error ??
			(error instanceof Error ? error.message : "unknown");
		console.error(
			`could not open the answer modal of the survey ${survey.id}`,
			{
				code,
				error,
			},
		);
		await tell(words.modalFailed(code));
	}
}

async function turnedOff(
	deps: SurveyActionDeps,
	survey: Survey,
): Promise<boolean> {
	try {
		return await deps.turnedOff(survey);
	} catch (error) {
		// Sending is what a channel turns off, so a setting that cannot be read does not let it through.
		console.error(
			`could not read whether questions are turned off for the survey ${survey.id}; not sending`,
			error,
		);
		return true;
	}
}

async function tellOutcome(
	outcome: SurveyOperationOutcome,
	locale: Locale,
	tell: (message: string) => Promise<void>,
): Promise<void> {
	const text = surveyOutcomeText(outcome, locale);
	if (text !== null) {
		await tell(text);
	}
}

// The people are added and told already, so a card that cannot be rewritten only leaves its button standing; another
// press adds no one again.
async function redrawAddition(
	event: SurveyActionEvent,
	deps: SurveyActionDeps,
	survey: Survey,
	userIds: readonly string[],
): Promise<void> {
	try {
		const names = await deps.names.names(userIds).catch((error: unknown) => {
			console.error(
				`could not read the names of the people added to the survey ${survey.id}`,
				error,
			);
			return new Map<string, string>();
		});
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			additionCard({
				survey,
				recipients: [],
				targets: [],
				names,
				userIds,
				added: true,
			}),
		);
	} catch (error) {
		console.warn(
			`could not rewrite the card adding people to the survey ${survey.id}`,
			error,
		);
	}
}
