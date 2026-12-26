import { platformOfThread } from "../chat/platforms";
import {
	type DocumentSearchResult,
	type FoundDocument,
	MAX_QUERY_LENGTH,
} from "../document-search/search";
import type { Locale } from "../i18n/locale";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, RepoName } from "../types";
import { evidenceWords } from "./evidence-messages";
import type {
	ApprovalEvidenceModel,
	EvidenceCandidate,
	EvidenceRequest,
	ExtractedEvidence,
} from "./evidence-model";
import type { ApprovalStore } from "./store";
import {
	APPROVAL_DIFFERENCE_ASPECTS,
	type ApplicablePolicy,
	type Approval,
	type ApprovalDifference,
	type ApprovalFinding,
	type ApprovalMaterials,
	type ApprovalSource,
	type SimilarCase,
} from "./types";

/** The most phrases searched for, as each is one search of every registered folder. */
export const MAX_SEARCH_TERMS = 3;

/** The most documents of the shared folders the model reads. */
export const MAX_EVIDENCE_DOCUMENTS = 8;

/** The most past approvals the model reads. */
export const MAX_EVIDENCE_APPROVALS = 5;

/** The most items of each kind kept. */
export const MAX_EVIDENCE_ITEMS = 5;

// A quote longer than this is not one or two sentences, and would fill the card.
const MAX_QUOTE_LENGTH = 500;
// A past approval's details are cut to this before the model reads them, so that a few long ones do not crowd out the rest.
const MAX_PAST_DETAILS = 1500;

/** What {@link gatherApprovalEvidence} works with. */
export interface ApprovalEvidenceDeps {
	/**
	 * Searches the registered shared folders with the Google link of `user` (`searchDocuments` with its deps bound).
	 */
	searchDocuments(input: {
		query: string;
		user: ChatUser;
		locale: Locale;
	}): Promise<DocumentSearchResult>;
	/** The past approvals kept by the agent. */
	approvals: Pick<ApprovalStore, "search">;
	model: ApprovalEvidenceModel;
	/** The repo the thread's tokens are recorded against; `null` when its channel is bound to none. */
	repo?: RepoName | null;
}

/**
 * Gathers the materials of `approval`: searches the registered shared folders, with the requester's Google link, and
 * the past approvals the agent kept for phrases made from what it asks for, and has the model pick out similar cases,
 * applicable rules and the differences in amount, counterparty and terms.
 *
 * Nothing the model writes is kept unless it is found where the model says it is: every quote, and every value of a
 * difference, has to be in the text of the document it names (and the request's own value in the request), compared
 * regardless of width, case and spaces; anything else is dropped. The model gives no words of its own, so no judgement
 * of the request can reach the card. A difference is kept with both values.
 *
 * What was not found, and why something could not be looked into (no folder registered, the requester has not linked
 * Google, cannot see the folders, a search or the model failed), is told as the reason of each kind, so that the
 * request goes on without it.
 *
 * @returns Materials that `parseApprovalMaterials` reads.
 */
export async function gatherApprovalEvidence(
	deps: ApprovalEvidenceDeps,
	approval: Approval,
): Promise<ApprovalMaterials> {
	const words = evidenceWords(approval.locale);
	const request: EvidenceRequest = {
		subject: approval.subject,
		details: approval.details,
		conditions: approval.conditions,
	};
	const usage = { threadId: approval.threadId, repo: deps.repo ?? null };
	const terms = await searchTerms(deps.model, request, usage);
	const [documents, past] = await Promise.all([
		searchFolders(deps, approval, terms),
		searchPast(deps.approvals, approval, terms),
	]);
	const candidates: EvidenceCandidate[] = [
		...documents.found.map(documentCandidate),
		...past.found.flatMap((each) => approvalCandidate(each, approval.locale)),
	];

	let grounded: Grounded = { similarCases: [], policies: [], differences: [] };
	let readFailed = false;
	if (candidates.length > 0) {
		try {
			grounded = groundEvidence(
				await deps.model.extract(request, candidates, usage),
				request,
				candidates,
			);
		} catch (error) {
			console.error(
				`could not read what was found for the approval ${approval.id}`,
				error,
			);
			readFailed = true;
		}
	}
	if (readFailed) {
		const unavailable = {
			kind: "unavailable" as const,
			reason: words.readFailed,
		};
		return {
			similarCases: unavailable,
			policies: unavailable,
			differences: unavailable,
		};
	}

	const documentsReason = documents.unavailable;
	const pastReason = past.unavailable ? words.pastFailed : null;
	return {
		similarCases: finding(grounded.similarCases, () => {
			if (documentsReason !== null && pastReason !== null) {
				return { kind: "unavailable", reason: documentsReason };
			}
			if (documentsReason !== null) {
				return {
					kind: "none",
					reason: words.similarNonePastOnly(documentsReason),
				};
			}
			if (pastReason !== null) {
				return {
					kind: "none",
					reason: words.similarNoneDocumentsOnly(pastReason),
				};
			}
			return { kind: "none", reason: words.similarNone };
		}),
		policies: finding(grounded.policies, () =>
			documentsReason !== null
				? { kind: "unavailable", reason: documentsReason }
				: { kind: "none", reason: words.policiesNone },
		),
		differences: finding(grounded.differences, () => {
			if (grounded.similarCases.length > 0 || grounded.policies.length > 0) {
				return { kind: "none", reason: words.differencesNone };
			}
			if (documentsReason !== null && pastReason !== null) {
				return { kind: "unavailable", reason: documentsReason };
			}
			return { kind: "none", reason: words.nothingToCompare };
		}),
	};
}

/** The items the model picked that were found where it said. */
export interface Grounded {
	similarCases: SimilarCase[];
	policies: ApplicablePolicy[];
	differences: ApprovalDifference[];
}

/**
 * Keeps of `extracted` what is found in `candidates` and `request`, each kind up to {@link MAX_EVIDENCE_ITEMS}: a case
 * or a rule whose quote is in the text of the candidate it names (a rule only from a document of the folders, not a
 * past approval), and a difference whose quote and other value are in that text, whose own value is in the request,
 * and whose two values differ. A candidate is a case once and a rule once; a difference once per candidate and aspect.
 * A case's outcome is the past approval's own, never the model's.
 */
export function groundEvidence(
	extracted: ExtractedEvidence,
	request: EvidenceRequest,
	candidates: readonly EvidenceCandidate[],
): Grounded {
	const texts = candidates.map((candidate) => foldText(candidate.text));
	const requestText = foldText(
		[
			request.subject,
			request.details,
			...request.conditions.flatMap((condition) => [
				condition.label,
				condition.value,
			]),
		].join("\n"),
	);
	const inCandidate = (index: number, passage: string) => {
		const wanted = foldText(passage);
		const text = texts[index];
		return wanted !== "" && text !== undefined && text.includes(wanted);
	};
	const sourceOf = (index: number, quote: string): ApprovalSource | null => {
		const candidate = candidates[index];
		const trimmed = quote.trim();
		if (
			candidate === undefined ||
			trimmed.length > MAX_QUOTE_LENGTH ||
			!inCandidate(index, trimmed)
		) {
			return null;
		}
		return { title: candidate.title, url: candidate.url, quote: trimmed };
	};

	const grounded: Grounded = {
		similarCases: [],
		policies: [],
		differences: [],
	};
	const cases = new Set<number>();
	for (const item of extracted.similarCases) {
		if (
			grounded.similarCases.length >= MAX_EVIDENCE_ITEMS ||
			cases.has(item.document)
		) {
			continue;
		}
		const source = sourceOf(item.document, item.quote);
		if (source === null) {
			continue;
		}
		cases.add(item.document);
		grounded.similarCases.push({
			source,
			outcome: candidates[item.document]?.outcome ?? null,
		});
	}
	const rules = new Set<number>();
	for (const item of extracted.policies) {
		if (
			grounded.policies.length >= MAX_EVIDENCE_ITEMS ||
			rules.has(item.document) ||
			candidates[item.document]?.kind !== "document"
		) {
			continue;
		}
		const source = sourceOf(item.document, item.quote);
		if (source === null) {
			continue;
		}
		rules.add(item.document);
		grounded.policies.push({ source });
	}
	const compared = new Set<string>();
	for (const item of extracted.differences) {
		const aspect = APPROVAL_DIFFERENCE_ASPECTS.find(
			(each) => each === item.aspect,
		);
		const key = `${item.document}:${item.aspect}`;
		const current = item.current.trim();
		const other = item.other.trim();
		if (
			grounded.differences.length >= MAX_EVIDENCE_ITEMS ||
			aspect === undefined ||
			compared.has(key) ||
			current === "" ||
			other === "" ||
			current.length > MAX_QUOTE_LENGTH ||
			other.length > MAX_QUOTE_LENGTH ||
			foldText(current) === foldText(other) ||
			!requestText.includes(foldText(current)) ||
			!inCandidate(item.document, other)
		) {
			continue;
		}
		const source = sourceOf(item.document, item.quote);
		if (source === null) {
			continue;
		}
		compared.add(key);
		grounded.differences.push({ aspect, current, other, source });
	}
	return grounded;
}

/**
 * Asks the model for the phrases to search for, and falls back on the subject and the terms' values when it gives
 * none that can be searched: the materials should not be lost to a failed call.
 */
async function searchTerms(
	model: ApprovalEvidenceModel,
	request: EvidenceRequest,
	usage: { threadId: string; repo: RepoName | null },
): Promise<string[]> {
	let given: string[] = [];
	try {
		given = await model.searchTerms(request, usage);
	} catch (error) {
		console.warn(
			"could not have the search phrases of an approval written",
			error,
		);
	}
	const terms = usableTerms(given);
	return terms.length > 0
		? terms
		: usableTerms([
				request.subject,
				...request.conditions.map((condition) => condition.value),
			]);
}

function usableTerms(terms: readonly string[]): string[] {
	const seen = new Set<string>();
	const kept: string[] = [];
	for (const term of terms) {
		const trimmed = term
			.replace(/\s+/gu, " ")
			.trim()
			.slice(0, MAX_QUERY_LENGTH)
			.trim();
		const key = foldText(trimmed);
		if (key === "" || seen.has(key)) {
			continue;
		}
		seen.add(key);
		kept.push(trimmed);
		if (kept.length >= MAX_SEARCH_TERMS) {
			break;
		}
	}
	return kept;
}

/**
 * Searches the registered folders for each phrase until one tells that they cannot be searched.
 *
 * @returns The documents found that have text to read, and why the folders could not be searched (`null` when they
 *   were).
 */
async function searchFolders(
	deps: ApprovalEvidenceDeps,
	approval: Approval,
	terms: readonly string[],
): Promise<{ found: FoundDocument[]; unavailable: string | null }> {
	const words = evidenceWords(approval.locale);
	const found = new Map<string, FoundDocument>();
	for (const query of terms) {
		let result: DocumentSearchResult;
		try {
			result = await deps.searchDocuments({
				query,
				user: approval.requester,
				locale: approval.locale,
			});
		} catch (error) {
			if (error instanceof RangeError) {
				continue;
			}
			console.error(
				`could not search the shared folders for the approval ${approval.id}`,
				error,
			);
			return {
				found: [...found.values()],
				unavailable: words.searchFailed(
					error instanceof ReferenceReadError ? error.message : String(error),
				),
			};
		}
		switch (result.kind) {
			case "no_folders":
				return { found: [], unavailable: words.noFolders };
			case "not_linked":
				return { found: [], unavailable: words.notLinked };
			case "no_access":
				return { found: [], unavailable: words.noAccess };
			case "none":
				break;
			case "found":
				for (const document of result.documents) {
					if (
						document.unreadable === null &&
						document.excerpts.length > 0 &&
						!found.has(document.url) &&
						found.size < MAX_EVIDENCE_DOCUMENTS
					) {
						found.set(document.url, document);
					}
				}
				break;
		}
	}
	return { found: [...found.values()], unavailable: null };
}

/** Searches the decided approvals for each phrase, leaving out `approval` itself. */
async function searchPast(
	approvals: ApprovalEvidenceDeps["approvals"],
	approval: Approval,
	terms: readonly string[],
): Promise<{ found: Approval[]; unavailable: boolean }> {
	const found = new Map<number, Approval>();
	try {
		for (const query of terms) {
			for (const each of await approvals.search({
				query,
				limit: MAX_EVIDENCE_APPROVALS,
			})) {
				if (each.id !== approval.id && found.size < MAX_EVIDENCE_APPROVALS) {
					found.set(each.id, each);
				}
			}
		}
	} catch (error) {
		console.error(
			`could not search the past approvals for the approval ${approval.id}`,
			error,
		);
		return { found: [...found.values()], unavailable: true };
	}
	return { found: [...found.values()], unavailable: false };
}

function documentCandidate(document: FoundDocument): EvidenceCandidate {
	return {
		kind: "document",
		title: document.title,
		url: document.url,
		text: document.excerpts.join("\n"),
		outcome: null,
	};
}

/** A past approval as the model reads it, with a link to its card; none when its thread gives no link. */
function approvalCandidate(
	approval: Approval,
	locale: Locale,
): EvidenceCandidate[] {
	const platform = platformOfThread(approval.threadId);
	const url =
		approval.requestMessageId === null
			? platform?.parseThreadId(approval.threadId)?.url
			: platform?.messageLink(approval.threadId, approval.requestMessageId);
	if (
		url === undefined ||
		url === null ||
		(approval.status !== "approved" && approval.status !== "rejected")
	) {
		return [];
	}
	const words = evidenceWords(locale).past;
	const outcome = words[approval.status];
	const details =
		approval.details.length > MAX_PAST_DETAILS
			? `${approval.details.slice(0, MAX_PAST_DETAILS)}…`
			: approval.details;
	return [
		{
			kind: "approval",
			title: words.title(approval.subject),
			url,
			text: [
				`${words.subject}: ${approval.subject}`,
				...approval.conditions.map(
					(condition) =>
						`${words.conditions}: ${condition.label}: ${condition.value}`,
				),
				`${words.details}: ${details}`,
				`${words.result}: ${outcome}`,
				...(approval.reason === null
					? []
					: [`${words.reason}: ${approval.reason}`]),
			].join("\n"),
			outcome,
		},
	];
}

function finding<Item>(
	items: Item[],
	otherwise: () => ApprovalFinding<Item>,
): ApprovalFinding<Item> {
	return items.length > 0 ? { kind: "found", items } : otherwise();
}

function foldText(text: string): string {
	return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}
