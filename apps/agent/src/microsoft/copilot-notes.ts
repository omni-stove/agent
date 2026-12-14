import type { MeetingSummary } from "../chat-history/types";

/** What Microsoft 365 Copilot wrote about one transcript of a meeting (Graph's `callAiInsight`). */
export interface MeetingCopilotNotes extends MeetingSummary {
	/** Graph's ID of the insight. */
	id: string;
	/** When the call it covers started, as Graph gave it (ISO 8601); empty when it gave none. */
	createdAt: string;
}

interface GraphNote {
	title?: unknown;
	text?: unknown;
	subpoints?: unknown;
}

interface GraphActionItem {
	title?: unknown;
	text?: unknown;
	ownerDisplayName?: unknown;
}

interface GraphAiInsight {
	id?: unknown;
	createdDateTime?: unknown;
	meetingNotes?: unknown;
	actionItems?: unknown;
}

/**
 * Turns a `callAiInsight` that Graph returned into {@link MeetingCopilotNotes}, keeping its notes and action items
 * and dropping the per-caller `viewpoint`.
 *
 * @param body The JSON body of `GET /copilot/users/{userId}/onlineMeetings/{meetingId}/aiInsights/{id}`.
 * @param id The insight's ID, used when the body gives none.
 * @returns The notes, or `null` when the insight has neither a note nor an action item with text.
 */
export function copilotNotesOf(
	body: unknown,
	id: string,
): MeetingCopilotNotes | null {
	if (typeof body !== "object" || body === null) {
		return null;
	}
	const insight = body as GraphAiInsight;
	const notes = arrayOf<GraphNote>(insight.meetingNotes).flatMap((note) => {
		const title = textOf(note.title);
		const text = textOf(note.text);
		const subpoints = arrayOf<GraphNote>(note.subpoints).flatMap((point) => {
			const pointTitle = textOf(point.title);
			const pointText = textOf(point.text);
			return pointTitle === "" && pointText === ""
				? []
				: [{ title: pointTitle, text: pointText }];
		});
		return title === "" && text === "" && subpoints.length === 0
			? []
			: [{ title, text, subpoints }];
	});
	const actionItems = arrayOf<GraphActionItem>(insight.actionItems).flatMap(
		(item) => {
			const title = textOf(item.title);
			const text = textOf(item.text);
			const owner = textOf(item.ownerDisplayName);
			return title === "" && text === ""
				? []
				: [{ title, text, owner: owner === "" ? null : owner }];
		},
	);
	if (notes.length === 0 && actionItems.length === 0) {
		return null;
	}
	return {
		id: typeof insight.id === "string" && insight.id !== "" ? insight.id : id,
		createdAt: textOf(insight.createdDateTime),
		notes,
		actionItems,
	};
}

function arrayOf<T>(value: unknown): T[] {
	return Array.isArray(value)
		? value.filter(
				(item): item is T => typeof item === "object" && item !== null,
			)
		: [];
}

function textOf(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}
