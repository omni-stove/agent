import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import { parseRefixAction, type RefixActionPayload } from "./card";
import type { RefixOutcome } from "./refix";

/**
 * Carries out 「修正をやり直す」: `refixPullRequest` with the Worker's GitHub client, users and channels, in the
 * channel of the event's thread.
 */
export type PressRefixButton = (
	payload: RefixActionPayload,
	user: ChatUser,
) => Promise<RefixOutcome>;

/**
 * Handles a press of 「修正をやり直す」 on the card of `list_pull_requests`: carries it out through `press` and
 * tells the thread who started it on which PR. No model is involved, and the card is left as it is.
 *
 * An unregistered presser and a press that does not fit are told only to the presser; a push GitHub refused is
 * posted to the thread.
 *
 * @param locale The language of what is told.
 * @returns `false` if the action is not 「修正をやり直す」, so the caller can route it elsewhere.
 */
export async function handleRefixAction(
	event: QuestionActionEvent,
	press: PressRefixButton,
	locale: Locale = DEFAULT_LOCALE,
): Promise<boolean> {
	const payload = parseRefixAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const platform = parsePlatform(event.adapter.name);
	if (platform === null) {
		return false;
	}
	const tell = (message: string) =>
		event.thread.postEphemeral(event.user.userId, message, {
			fallbackToDM: false,
		});
	const user: ChatUser = { platform, userId: event.user.userId };
	const outcome = await press(payload, user);
	switch (outcome.kind) {
		case "unregistered":
			await tell(
				"登録されていないため修正をやり直せません。登録済みの人に、agent への登録を頼んでください",
			);
			return true;
		case "rejected":
			await tell(outcome.reason);
			return true;
		case "failed":
			await event.thread.post(
				`PR #${payload.pull} の修正をやり直せませんでした: ${outcome.reason}`,
			);
			return true;
		case "started":
			await event.thread.post(
				`🔄 PR #${outcome.pull.number} の修正をやり直します（${mention(user)}）。CI と自動修正が走り直します: ${outcome.pull.url}`,
			);
			return true;
	}
}
