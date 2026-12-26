import { CardText, Modal, type ModalElement, TextInput } from "chat";
import { inertText } from "../surveys/card";
import { MAX_SUBJECT_SHOWN, truncated } from "./card";
import { approvalWords } from "./card-messages";
import type { Approval, ApprovalDecision } from "./types";

/** The callback ID of {@link decisionModal}. */
export const APPROVAL_DECISION_MODAL = "approval_decision";

/** The ID of the modal's input of the reason. */
export const APPROVAL_REASON_FIELD = "approval_reason";

/** The most characters a reason may have: the limit of a Slack text input. */
export const MAX_REASON_LENGTH = 3000;

/**
 * Builds the modal the approver decides `approval` in, opened by 承認 or 差し戻し: the subject and a reason, required
 * to reject and optional to approve. Its private metadata carries the approval and the decision
 * ({@link parseDecisionModalMetadata}); read the reason with {@link readDecisionModal}.
 */
export function decisionModal(input: {
	approval: Approval;
	decision: ApprovalDecision;
}): ModalElement {
	const { approval, decision } = input;
	const words = approvalWords(approval.locale);
	const rejecting = decision === "rejected";
	return Modal({
		callbackId: APPROVAL_DECISION_MODAL,
		title: rejecting ? words.modal.rejectTitle : words.modal.approveTitle,
		submitLabel: words.modal.submit,
		closeLabel: words.modal.close,
		privateMetadata: JSON.stringify({ approvalId: approval.id, decision }),
		children: [
			CardText(
				`${words.fields.subject}: ${truncated(inertText(approval.subject), MAX_SUBJECT_SHOWN)}`,
			),
			TextInput({
				id: APPROVAL_REASON_FIELD,
				label: words.modal.reason,
				multiline: true,
				maxLength: MAX_REASON_LENGTH,
				placeholder: rejecting
					? words.modal.rejectReasonHint
					: words.modal.approveReasonHint,
				...(rejecting ? {} : { optional: true }),
			}),
		],
	});
}

/**
 * Reads the private metadata of {@link decisionModal}.
 *
 * @returns The approval and the decision, or `null` if it does not parse.
 */
export function parseDecisionModalMetadata(
	metadata: string | undefined,
): { approvalId: number; decision: ApprovalDecision } | null {
	let parsed: unknown;
	try {
		parsed = metadata === undefined ? null : JSON.parse(metadata);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { approvalId, decision } = parsed as Record<string, unknown>;
	return typeof approvalId === "number" &&
		Number.isSafeInteger(approvalId) &&
		(decision === "approved" || decision === "rejected")
		? { approvalId, decision }
		: null;
}

/**
 * Reads the reason submitted in {@link decisionModal}.
 *
 * @returns The reason, trimmed, `null` when blank; or the error to show at the field when a rejection has none or it
 *   is too long.
 */
export function readDecisionModal(
	approval: Pick<Approval, "locale">,
	decision: ApprovalDecision,
	values: Readonly<Record<string, string | undefined>>,
):
	| { kind: "reason"; reason: string | null }
	| { kind: "errors"; errors: Record<string, string> } {
	const words = approvalWords(approval.locale).outcomes;
	const reason = values[APPROVAL_REASON_FIELD]?.trim() ?? "";
	if (reason.length > MAX_REASON_LENGTH) {
		return {
			kind: "errors",
			errors: {
				[APPROVAL_REASON_FIELD]: words.reasonTooLong(MAX_REASON_LENGTH),
			},
		};
	}
	if (reason === "" && decision === "rejected") {
		return {
			kind: "errors",
			errors: { [APPROVAL_REASON_FIELD]: words.reasonRequired },
		};
	}
	return { kind: "reason", reason: reason === "" ? null : reason };
}
