import type { Locale } from "../i18n/locale";
import type { ProposalActionEvent } from "../proposals/actions";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import { parseReleaseDemoAction, releaseDemoCard } from "./card";
import {
	askToRemakeReleaseDemo,
	discardReleaseDemo,
	publishReleaseDemo,
	type ReleaseDemoDeskDeps,
} from "./desk";
import { releaseDemoWords } from "./messages";
import type { ReleaseDemoRecord } from "./store";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleReleaseDemoAction} uses, the same as a proposal card's:
 * a question card's, and the thread's `subscribe`. Pass the event from `chat.onAction` as is.
 */
export type ReleaseDemoActionEvent = ProposalActionEvent;

/**
 * Handles a button press on a demo card, writing only to D1 and dispatching release-demo.yml. No model is involved.
 *
 * - 「公開する」 publishes it ({@link publishReleaseDemo}) and redraws the card with who asked.
 * - 「出さない」 discards it ({@link discardReleaseDemo}) and redraws the card.
 * - 「作り直す」 marks it `remaking` ({@link askToRemakeReleaseDemo}), redraws the card, and, when the press comes from
 *   the card's own thread, subscribes that thread and asks the presser there what to change, so that their reply
 *   reaches the conversation without a mention. Elsewhere only the card asks, as subscribing the channel would make
 *   every post in it a turn.
 * - A presser without a GitHub link, a draft that is not recorded, one already answered, and a dispatch that failed
 *   are told only to the presser. An answered one's card is redrawn as it stands.
 *
 * @param deps Where drafts are recorded, GitHub, and the registrations the presser's GitHub login is read from.
 * @param locale The channel's language, which the card and what is told are in.
 * @returns `false` if the action is not a demo card's button, so the caller can route it elsewhere.
 */
export async function handleReleaseDemoAction(
	event: ReleaseDemoActionEvent,
	deps: ReleaseDemoDeskDeps,
	locale: Locale,
): Promise<boolean> {
	const payload = parseReleaseDemoAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const platform = parsePlatform(event.adapter.name);
	if (platform === null) {
		return false;
	}
	const user: ChatUser = { platform, userId: event.user.userId };
	const tell = (message: string) =>
		event.thread.postEphemeral(user.userId, message, {
			fallbackToDM: false,
		});
	const input = { draftId: payload.draft, user };
	const outcome =
		payload.kind === "publish"
			? await publishReleaseDemo(deps, input, locale)
			: payload.kind === "discard"
				? await discardReleaseDemo(deps, input, locale)
				: await askToRemakeReleaseDemo(deps, input, locale);
	switch (outcome.kind) {
		case "refused":
		case "failed":
			await tell(outcome.reason);
			return true;
		case "closed": {
			await redraw(event, outcome.demo, locale);
			const { status } = outcome.demo;
			if (status !== "drafted") {
				await tell(releaseDemoWords(locale).closed[status]);
			}
			return true;
		}
		case "answered":
			await redraw(event, outcome.demo, locale);
			if (outcome.demo.status === "remaking") {
				await askInstructions(event, outcome.demo, user, locale);
			}
			return true;
	}
}

/** Subscribes the card's thread and asks `user` there what to change, if the press came from that thread. */
async function askInstructions(
	event: ReleaseDemoActionEvent,
	demo: ReleaseDemoRecord,
	user: ChatUser,
	locale: Locale,
): Promise<void> {
	if (event.threadId !== demo.threadId) {
		console.info(
			`the remake of the draft ${demo.draftId} was pressed in ${event.threadId}, not in its card's thread ${demo.threadId}; only the card asks what to change`,
		);
		return;
	}
	await event.thread.subscribe();
	await event.thread.post(
		releaseDemoWords(locale).askInstructions(mention(user)),
	);
}

/** Redraws the pressed card from `demo`; a failure is logged, as the answer stands. */
async function redraw(
	event: ReleaseDemoActionEvent,
	demo: ReleaseDemoRecord,
	locale: Locale,
): Promise<void> {
	try {
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			releaseDemoCard(demo, locale),
		);
	} catch (error) {
		console.warn(
			`could not redraw the demo card ${event.messageId} of the draft ${demo.draftId} in ${event.threadId}`,
			error,
		);
	}
}
