import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import { mention } from "../questions/card";
import type { DecisionRecord } from "../types";
import { resumesWorker } from "./ci-gate";

type CardPart =
	| ReturnType<typeof CardText>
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
 * - `resend`: write the decision to GitHub and resume the worker again after that failed.
 */
export type DecisionActionPayload =
	| { kind: "option"; decision: number; option: string }
	| { kind: "delegate"; decision: number }
	| { kind: "resend"; decision: number };

/**
 * Builds the card that asks a `needs_decision`, and that replaces itself once it is decided.
 *
 * While open, the card shows the reason, the PR or issue, each option's description, a button per option (the
 * recommended one labelled 「（推奨）」), 「任せる」 when there is a recommendation, and a note that other ideas
 * can be replied in the thread. Once decided it shows the answer and who gave it, followed by where handing
 * it back to GitHub got (resuming the worker, or for 「手元で引き取る」 taking its label off); if that failed,
 * 「送り直す」.
 *
 * Button action IDs start with {@link DECISION_ACTION_PREFIX} and are unique within the card, as Slack
 * requires; the button's value is a {@link DecisionActionPayload} (read it with {@link parseDecisionAction}).
 */
export function decisionCard(decision: DecisionRecord): CardElement {
	const children: CardPart[] = [
		CardText(`🤔 ${decision.reason}`),
		CardText(`対象: ${targetName(decision)} ${targetUrl(decision)}`),
	];
	const descriptions = decision.options
		.filter((option) => option.description.trim() !== "")
		.map((option) => `• ${option.label}: ${option.description}`);
	if (descriptions.length > 0) {
		children.push(CardText(descriptions.join("\n")));
	}
	if (decision.answer === null) {
		children.push(
			Actions(decisionButtons(decision)),
			Divider(),
			CardText("※ 別の案があればスレッドに返信してください"),
		);
	} else {
		children.push(CardText(`✅ ${decisionLine(decision)}`), Divider());
		children.push(...resumeFooter(decision));
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: "判断が必要です", children }) as CardElement;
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
 * @throws If the decision is not decided.
 */
export function decisionLine(decision: DecisionRecord): string {
	const { answer } = decision;
	if (answer === null) {
		throw new Error(`decision ${decision.id} is not decided`);
	}
	const chosen =
		answer.optionId === null
			? (answer.text ?? "")
			: (decision.options.find((option) => option.id === answer.optionId)
					?.label ?? answer.optionId);
	const by = mention(answer.decidedBy);
	return answer.delegated
		? `${chosen}（${by}・agent に任せた）`
		: `${chosen}（${by}）`;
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

function resumeFooter(decision: DecisionRecord): CardPart[] {
	const resumes = resumesWorker(decision);
	switch (decision.resume) {
		case "resumed":
			return [
				CardText(
					resumes
						? `決めたことを ${targetName(decision)} に書き、worker を再開しました`
						: `決めたことを ${targetName(decision)} に書き、Issue #${decision.issueNumber} から worker のラベル ${decision.resumeLabel} を外しました。手元で続けてください`,
				),
			];
		case "failed":
			return [
				CardText(
					resumes
						? "決めたことを GitHub に書けなかったか、worker を再開できませんでした。送り直してください"
						: "決めたことを GitHub に書けなかったか、worker のラベルを外せませんでした。送り直してください",
				),
				Actions([
					button(
						"resend",
						"送り直す",
						{ kind: "resend", decision: decision.id },
						"primary",
					),
				]),
			];
		default:
			return [
				CardText(
					resumes
						? "決めたことを GitHub に書き、worker を再開しています"
						: "決めたことを GitHub に書き、worker のラベルを外しています",
				),
			];
	}
}

function decisionButtons(decision: DecisionRecord) {
	const options = decision.options.map((option, index) => {
		const recommended = option.id === decision.recommended;
		return button(
			String(index),
			recommended ? `${option.label}（推奨）` : option.label,
			{ kind: "option", decision: decision.id, option: option.id },
			recommended ? "primary" : undefined,
		);
	});
	if (decision.recommended === null) {
		return options;
	}
	return [
		...options,
		button("delegate", "任せる", { kind: "delegate", decision: decision.id }),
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
