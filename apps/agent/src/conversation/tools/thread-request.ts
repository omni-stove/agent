import type { Locale } from "../../i18n/locale";
import type { ThreadStore } from "../../questions/store";
import type { RequestRecord } from "../../types";
import { ToolError } from "../errors";
import { type RequestName, requestWords } from "./request-messages";

/** The JSON Schema of the optional `issue_number` input that names which of the thread's requests a tool acts on. */
export const ISSUE_NUMBER_PROPERTY = {
	type: "integer",
	minimum: 1,
	description:
		"The parent issue number of the request, only when the posts name one and the thread has more than one request. Omit it for the thread's latest request.",
} as const;

/**
 * Finds the request a tool acts on: the one whose parent issue is `issueNumber`, or the thread's latest request
 * when it is omitted. A cancelled request is refused, as there is nothing left to act on.
 *
 * @param issueNumber The tool's `issue_number` input as the model sent it.
 * @param locale The thread's language, which a refusal is written in.
 * @throws {ToolError} If the thread has no such request, `issueNumber` is not a positive integer, or the
 *   request is cancelled; `final` but for the number that is not one.
 */
export function requestToActOn(
	store: ThreadStore,
	issueNumber: unknown,
	locale: Locale,
): RequestRecord {
	const words = requestWords(locale);
	let request: RequestRecord | null;
	if (issueNumber === undefined || issueNumber === null) {
		request = store.latestRequest();
		if (request === null) {
			throw new ToolError(words.noRequestYet, { final: true });
		}
	} else {
		if (
			typeof issueNumber !== "number" ||
			!Number.isSafeInteger(issueNumber) ||
			issueNumber < 1
		) {
			throw new ToolError(words.unknownParentNumber);
		}
		request = store.requestForIssueNumber(issueNumber);
		if (request === null) {
			throw new ToolError(words.noRequestForIssue(issueNumber), {
				final: true,
			});
		}
	}
	if (request.status === "cancelled") {
		throw new ToolError(words.requestCancelled(requestName(request)), {
			final: true,
		});
	}
	return request;
}

/** Names a request as its parent issue, `owner/name#number`, or `null` before its parent issue exists. */
export function requestName(request: RequestRecord): RequestName {
	return request.issueNumber === null
		? null
		: `${request.repo}#${request.issueNumber}`;
}
