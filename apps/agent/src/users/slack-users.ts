const SLACK_USERS_PAGE_SIZE = 200;

/** What {@link readSlackUsers} read of `users.list`. */
export interface SlackUsers {
	/** The users as Slack gives them, the entries that are not objects left out. */
	members: Record<string, unknown>[];
	/** `true` when Slack had more pages after the last one read. */
	truncated: boolean;
}

/**
 * Reads Slack's `users.list` page by page, 200 users a page, until Slack has no more pages or `maxPages` were read.
 * Used by `rootAdminCheckFor`'s list of admins and by the people lookup (`SlackPeople`).
 *
 * @param get Calls `users.list` with the query it is given (`limit`, and `cursor` from the second page) and returns
 *   Slack's body; it throws when Slack refuses, and the error is passed on.
 * @param maxPages How many pages to read at most.
 * @throws {Error} When a page has no `members`, or whatever `get` throws.
 */
export async function readSlackUsers(
	get: (params: URLSearchParams) => Promise<Record<string, unknown>>,
	maxPages: number,
): Promise<SlackUsers> {
	const members: Record<string, unknown>[] = [];
	let cursor = "";
	for (let page = 0; page < maxPages; page++) {
		const params = new URLSearchParams({
			limit: String(SLACK_USERS_PAGE_SIZE),
		});
		if (cursor !== "") {
			params.set("cursor", cursor);
		}
		const body = await get(params);
		if (!Array.isArray(body.members)) {
			throw new Error("Slack users.list returned no members");
		}
		for (const member of body.members) {
			if (
				typeof member === "object" &&
				member !== null &&
				!Array.isArray(member)
			) {
				members.push(member as Record<string, unknown>);
			}
		}
		const next = (body.response_metadata as { next_cursor?: unknown } | null)
			?.next_cursor;
		if (typeof next !== "string" || next === "") {
			return { members, truncated: false };
		}
		cursor = next;
	}
	return { members, truncated: true };
}
