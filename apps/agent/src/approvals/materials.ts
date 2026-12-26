import {
	APPROVAL_DIFFERENCE_ASPECTS,
	type ApplicablePolicy,
	type ApprovalCondition,
	type ApprovalDifference,
	type ApprovalFinding,
	type ApprovalMaterials,
	type ApprovalSource,
	type SimilarCase,
} from "./types";

/**
 * Reads `value` as {@link ApprovalMaterials}, trimming its texts: what the store keeps, and what the step that gathers
 * the materials hands over.
 *
 * Each kind is `found` with at least one item, or `none` or `unavailable` with a reason, so that a card can always
 * tell what was not found. Every source has a title, a quote and an `http:` or `https:` URL.
 *
 * @returns The materials, or `null` when anything does not fit.
 */
export function parseApprovalMaterials(
	value: unknown,
): ApprovalMaterials | null {
	const fields = record(value);
	if (fields === null) {
		return null;
	}
	const similarCases = finding(fields.similarCases, similarCase);
	const policies = finding(fields.policies, policy);
	const differences = finding(fields.differences, difference);
	if (similarCases === null || policies === null || differences === null) {
		return null;
	}
	return { similarCases, policies, differences };
}

/**
 * Reads `value` as the terms of an approval, trimming them.
 *
 * @returns The terms, or `null` when one has a blank label or value, or a label repeats.
 */
export function parseApprovalConditions(
	value: unknown,
): ApprovalCondition[] | null {
	if (!Array.isArray(value)) {
		return null;
	}
	const conditions: ApprovalCondition[] = [];
	for (const each of value) {
		const fields = record(each);
		const label = text(fields?.label);
		const given = text(fields?.value);
		if (label === null || given === null) {
			return null;
		}
		if (conditions.some((condition) => condition.label === label)) {
			return null;
		}
		conditions.push({ label, value: given });
	}
	return conditions;
}

function finding<Item>(
	value: unknown,
	item: (value: unknown) => Item | null,
): ApprovalFinding<Item> | null {
	const fields = record(value);
	if (fields === null) {
		return null;
	}
	switch (fields.kind) {
		case "found": {
			if (!Array.isArray(fields.items) || fields.items.length === 0) {
				return null;
			}
			const items: Item[] = [];
			for (const each of fields.items) {
				const read = item(each);
				if (read === null) {
					return null;
				}
				items.push(read);
			}
			return { kind: "found", items };
		}
		case "none":
		case "unavailable": {
			const reason = text(fields.reason);
			if (reason === null) {
				return null;
			}
			return fields.kind === "none"
				? { kind: "none", reason }
				: { kind: "unavailable", reason };
		}
		default:
			return null;
	}
}

function similarCase(value: unknown): SimilarCase | null {
	const fields = record(value);
	const read = source(fields?.source);
	if (fields === null || read === null) {
		return null;
	}
	if (fields.outcome === null || fields.outcome === undefined) {
		return { source: read, outcome: null };
	}
	const outcome = text(fields.outcome);
	return outcome === null ? null : { source: read, outcome };
}

function policy(value: unknown): ApplicablePolicy | null {
	const read = source(record(value)?.source);
	return read === null ? null : { source: read };
}

function difference(value: unknown): ApprovalDifference | null {
	const fields = record(value);
	const aspect = APPROVAL_DIFFERENCE_ASPECTS.find(
		(each) => each === fields?.aspect,
	);
	const current = text(fields?.current);
	const other = text(fields?.other);
	const read = source(fields?.source);
	if (
		aspect === undefined ||
		current === null ||
		other === null ||
		read === null
	) {
		return null;
	}
	return { aspect, current, other, source: read };
}

function source(value: unknown): ApprovalSource | null {
	const fields = record(value);
	const title = text(fields?.title);
	const quote = text(fields?.quote);
	const url = webUrl(fields?.url);
	return title === null || quote === null || url === null
		? null
		: { title, url, quote };
}

function webUrl(value: unknown): string | null {
	const given = text(value);
	if (given === null) {
		return null;
	}
	let url: URL;
	try {
		url = new URL(given);
	} catch {
		return null;
	}
	return url.protocol === "https:" || url.protocol === "http:"
		? url.href
		: null;
}

function text(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
