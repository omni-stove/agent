import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardLink,
	CardText,
	Divider,
} from "chat";
import type { Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { DecisionRecord } from "../types";
import { resumeAction } from "./github-asks";
import { decisionWords } from "./messages";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof CardLink>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

/**
 * Every action ID on a decision card starts with this, so the action handler can tell its buttons apart from
 * a question card's (`question:`).
 */
export const DECISION_ACTION_PREFIX = "decision:";

/**
 * What a decision card's button asks for, carried in the button's value as JSON.
 *
 * - `option`: choose `option` for `decision`.
 * - `delegate`: leave `decision` to the agent (「任せる」), which takes the recommended option.
 * - `resend`: write the decision to GitHub and resume the worker again after that failed or was cut off.
 */
export type DecisionActionPayload =
	| { kind: "option"; decision: number; option: string }
	| { kind: "delegate"; decision: number }
	| { kind: "resend"; decision: number };

/**
 * Builds the card that asks a `needs_decision`, and that replaces itself once it is decided.
 *
 * While open, the card shows a link to the PR or issue, the reason, each option's description, a button per option (the
 * recommended one labelled 「（推奨）」), 「任せる」 when there is a recommendation, and a note that other ideas
 * can be replied in the thread. Once decided it shows the answer and who gave it, followed by where handing
 * it back to GitHub got (see `resumeAction`: resuming the worker, taking its label off, closing the issue, or
 * running CI Gate's autofix again); while it is under way or if it failed, 「送り直す」, which a decision under way
 * takes only once it has been `resuming` for `STALE_RESUMING_MS`.
 *
 * Button action IDs start with {@link DECISION_ACTION_PREFIX} and are unique within the card, as Slack
 * requires; the button's value is a {@link DecisionActionPayload} (read it with {@link parseDecisionAction}).
 *
 * @param locale The thread's language, which the card's own words are in.
 * @feature answer_question
 */
export function decisionCard(
	decision: DecisionRecord,
	locale: Locale,
): CardElement {
	const words = decisionWords(locale);
	// The link leads the card in place of a title, so the PR or issue is named once.
	const children: CardPart[] = [
		CardLink({ label: targetName(decision), url: targetUrl(decision) }),
		CardText(`🤔 ${decision.reason}`),
	];
	const descriptions = decision.options
		.filter((option) => option.description.trim() !== "")
		.map((option) => `• ${option.label}: ${option.description}`);
	if (descriptions.length > 0) {
		children.push(CardText(descriptions.join("\n")));
	}
	if (decision.answer === null) {
		children.push(
			Actions(decisionButtons(decision, locale)),
			Divider(),
			CardText(words.replyOtherIdea),
		);
	} else {
		children.push(CardText(`✅ ${decisionLine(decision, locale)}`), Divider());
		children.push(...resumeFooter(decision, locale));
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ children }) as CardElement;
}

/**
 * Reads the payload of a decision card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a decision card's button or its value is malformed
 *   (a card from an older version, or a forged request).
 */
export function parseDecisionAction(
	actionId: string,
	value: string | undefined,
): DecisionActionPayload | null {
	if (!actionId.startsWith(DECISION_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const payload = parsed as Record<string, unknown>;
	const decision = payload.decision;
	if (typeof decision !== "number" || !Number.isSafeInteger(decision)) {
		return null;
	}
	switch (payload.kind) {
		case "option":
			return typeof payload.option === "string" && payload.option !== ""
				? { kind: "option", decision, option: payload.option }
				: null;
		case "delegate":
		case "resend":
			return { kind: payload.kind, decision };
		default:
			return null;
	}
}

/**
 * Describes a decided decision's answer in one line, e.g. 「並べて残す（<@U1>・agent に任せた）」.
 *
 * @param locale The language of the words around the answer.
 * @throws If the decision is not decided.
 */
export function decisionLine(decision: DecisionRecord, locale: Locale): string {
	const { answer } = decision;
	if (answer === null) {
		throw new Error(`decision ${decision.id} is not decided`);
	}
	const chosen =
		answer.optionId === null
			? (answer.text ?? "")
			: (decision.options.find((option) => option.id === answer.optionId)
					?.label ?? answer.optionId);
	return decisionWords(locale).decided(
		chosen,
		mention(answer.decidedBy),
		answer.delegated,
	);
}

/** Returns how the decision's PR, or its issue when there is no PR, is named on the card, e.g. 「PR #7」. */
export function targetName(decision: DecisionRecord): string {
	return decision.prNumber === null
		? `Issue #${decision.issueNumber}`
		: `PR #${decision.prNumber}`;
}

function targetUrl(decision: DecisionRecord): string {
	return decision.prNumber === null
		? `https://github.com/${decision.repo}/issues/${decision.issueNumber}`
		: `https://github.com/${decision.repo}/pull/${decision.prNumber}`;
}

function resumeFooter(decision: DecisionRecord, locale: Locale): CardPart[] {
	const words = decisionWords(locale);
	const action = resumeAction(decision);
	switch (decision.resume) {
		case "resumed":
			return [
				CardText(
					words.resumed({
						action,
						issue: decision.issueNumber,
						label: decision.resumeLabel,
					}),
				),
			];
		case "failed":
			return [
				CardText(words.resumeFailed(action)),
				Actions([resendButton(decision, locale)]),
			];
		// The card is not redrawn when the Durable Object is evicted mid-call, so the button has to be there already.
		default:
			return [
				CardText(words.resuming(action)),
				CardText(words.resendIfStuck),
				Actions([resendButton(decision, locale)]),
			];
	}
}

function resendButton(decision: DecisionRecord, locale: Locale) {
	return button(
		"resend",
		decisionWords(locale).resend,
		{ kind: "resend", decision: decision.id },
		"primary",
	);
}

function decisionButtons(decision: DecisionRecord, locale: Locale) {
	const words = decisionWords(locale);
	const options = decision.options.map((option, index) => {
		const recommended = option.id === decision.recommended;
		return button(
			String(index),
			recommended ? words.recommended(option.label) : option.label,
			{ kind: "option", decision: decision.id, option: option.id },
			recommended ? "primary" : undefined,
		);
	});
	if (decision.recommended === null) {
		return options;
	}
	return [
		...options,
		button("delegate", words.delegate, {
			kind: "delegate",
			decision: decision.id,
		}),
	];
}

// Action IDs are built from positions rather than the worker's option IDs, which Slack would cap at 255 characters.
function button(
	suffix: string,
	label: string,
	payload: DecisionActionPayload,
	style?: "primary",
) {
	return Button({
		id: `${DECISION_ACTION_PREFIX}${suffix}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
