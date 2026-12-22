import { ToolError } from "../errors";

/**
 * The answer of a `check…` function of the request actions: whether the action can be done on its target now,
 * without having done it.
 *
 * `ok: true` carries what the check read (the issue, the request, the label to use), which the action goes on
 * with; `ok: false` carries the reason to give the user, in the thread's language, as the tool would refuse.
 *
 * @example
 *   const checked = await checkRetry(deps, { issueNumber: 12, locale });
 *   if (!checked.ok) return checked.reason;
 */
export type Checked<T extends object> = ({ ok: true } & T) | Refused;

/** A {@link Checked} that refuses, with the reason for the user. */
export interface Refused {
	ok: false;
	reason: string;
}

/** Builds a {@link Refused} from `reason`. */
export function refused(reason: string): Refused {
	return { ok: false, reason };
}

/**
 * Returns what an accepting {@link Checked} carries, for an action that goes on after its check.
 *
 * @throws {ToolError} With the reason, `final`, when `checked` refuses.
 */
export function accepted<T extends object>(checked: Checked<T>): T {
	if (!checked.ok) {
		// The actions are reached only through `request`'s `change`, whose route hands them a target it has already
		// read, so what is left to refuse is the target's state on GitHub or in the thread, not how it was written.
		throw new ToolError(checked.reason, { final: true });
	}
	return checked;
}
