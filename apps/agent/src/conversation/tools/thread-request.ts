import type { ThreadStore } from "../../questions/store";
import type { RequestRecord } from "../../types";
import { ToolError } from "../errors";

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
 * @throws {ToolError} If the thread has no such request, `issueNumber` is not a positive integer, or the
 *   request is cancelled.
 */
export function requestToActOn(
	store: ThreadStore,
	issueNumber: unknown,
): RequestRecord {
	let request: RequestRecord | null;
	if (issueNumber === undefined || issueNumber === null) {
		request = store.latestRequest();
		if (request === null) {
			throw new ToolError("このスレッドにはまだ依頼がありません");
		}
	} else {
		if (
			typeof issueNumber !== "number" ||
			!Number.isSafeInteger(issueNumber) ||
			issueNumber < 1
		) {
			throw new ToolError(
				"依頼の親 Issue の番号が分かりませんでした。#12 のように番号で指定してください",
			);
		}
		request = store.requestForIssueNumber(issueNumber);
		if (request === null) {
			throw new ToolError(
				`#${issueNumber} を親 Issue とする依頼はこのスレッドにありません`,
			);
		}
	}
	if (request.status === "cancelled") {
		throw new ToolError(`${requestLabel(request)}は取り消されています`);
	}
	return request;
}

/** Names a request for the thread, e.g. 「依頼 acme/app#12 」 or, before its parent issue exists, 「この依頼」. */
export function requestLabel(request: RequestRecord): string {
	return request.issueNumber === null
		? "この依頼"
		: `依頼 ${request.repo}#${request.issueNumber} `;
}
