import type { Locale } from "../i18n/locale";
import type { RepoName } from "../types";
import { investigationWords } from "./messages";
import type { InvestigatorResult } from "./types";

/** One place in the repo an answer or a verdict rests on, as investigator-result.schema.json's `sources[]`. */
export type InvestigatorSource = InvestigatorResult["sources"][number];

/**
 * Writes the Markdown posted in a question's thread when investigator.yml answered it: the heading, the answer, each
 * requirement's verdict with its reason and sources, the answer's own sources, and the run.
 *
 * Every source links to its file on GitHub at `commit` (the checkout the investigator read), with its line range, so
 * that the link still shows what was read after the repo moves on.
 *
 * @param input `repo` and `commit` from the webhook; `result` its answer; `runUrl` the run that answered; `locale`
 *   the thread's language, which the headings and verdicts are written in (the answer is as the investigator wrote
 *   it).
 * @feature ask_repo
 */
export function investigationAnswer(input: {
	repo: RepoName;
	commit: string;
	result: InvestigatorResult;
	runUrl: string;
	locale: Locale;
}): string {
	const { repo, commit, result } = input;
	const words = investigationWords(input.locale);
	const sections = [words.answerHeading(repo), result.answer.trim()];
	if (result.findings.length > 0) {
		const findings = result.findings.map((finding) => {
			const line = `- **${words.verdicts[finding.verdict]}** ${oneLine(finding.requirement)}: ${oneLine(finding.reason)}`;
			const sources = uniqueSources(finding.sources);
			return sources.length === 0
				? line
				: `${line}\n  ${words.findingSources}: ${sources.map((source) => sourceLink(repo, commit, source)).join(", ")}`;
		});
		sections.push([words.findingsHeading, ...findings].join("\n"));
	}
	const sources = uniqueSources(result.sources);
	if (sources.length > 0) {
		sections.push(
			[
				words.sourcesHeading,
				...sources.map((source) => `- ${sourceLink(repo, commit, source)}`),
			].join("\n"),
		);
	}
	sections.push(words.runLink(input.runUrl));
	return sections.filter((section) => section !== "").join("\n\n");
}

/**
 * Returns the URL of `source`'s lines in `repo` at `commit` (`https://github.com/<repo>/blob/<commit>/<path>#L<a>-L<b>`),
 * or `null` when its path is not a plain relative path (empty, or with `.` or `..` segments), whose link could lead
 * away from the file.
 */
export function sourceUrl(
	repo: RepoName,
	commit: string,
	source: InvestigatorSource,
): string | null {
	const segments = source.path.replace(/^(\.\/|\/)+/, "").split("/");
	if (
		segments.some(
			(segment) => segment === "" || segment === "." || segment === "..",
		)
	) {
		return null;
	}
	const path = segments.map(encodeURIComponent).join("/");
	return `https://github.com/${repo}/blob/${commit}/${path}#${lineAnchor(source)}`;
}

/** Writes `source` as a Markdown link to its lines ({@link sourceUrl}), or as code when it cannot be linked. */
function sourceLink(
	repo: RepoName,
	commit: string,
	source: InvestigatorSource,
): string {
	const url = sourceUrl(repo, commit, source);
	const label = `${source.path} ${lineAnchor(source)}`;
	return url === null
		? `\`${label.replaceAll("`", "'")}\``
		: `[${label.replace(/[[\]\\]/g, "\\$&")}](${url})`;
}

/** `L<n>` for one line, `L<first>-L<last>` for a range, whichever way round the investigator wrote it. */
function lineAnchor(source: InvestigatorSource): string {
	const first = Math.min(source.start_line, source.end_line);
	const last = Math.max(source.start_line, source.end_line);
	return first === last ? `L${first}` : `L${first}-L${last}`;
}

function uniqueSources(
	sources: readonly InvestigatorSource[],
): InvestigatorSource[] {
	const seen = new Set<string>();
	return sources.filter((source) => {
		const key = `${source.path}#${lineAnchor(source)}`;
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

// A requirement or reason with line breaks would end its list item early.
function oneLine(text: string): string {
	return text.trim().replace(/\s*\n\s*/g, " ");
}
