import { GitHubError } from "../github/errors";
import type { LocaleSource } from "../i18n/locale";
import type { GitHubOperations, RepoName } from "../types";
import { NonGoalError } from "./errors";
import { nonGoalWords } from "./messages";

/**
 * Where a repo keeps the design decisions it did not take. Fixed so that the conversation model, which may read
 * this one file, cannot be pointed at any other file of the repo.
 */
export const DESIGN_DECISIONS_PATH = "docs/design-decisions.md";

/** The first line of a `docs/design-decisions.md` written for a repo that had none. */
export const DESIGN_DECISIONS_TITLE = "# 設計で採らなかった案";

/** What {@link DesignDecisions} is built from; see its constructor. */
export interface DesignDecisionsOptions {
	github: GitHubOperations;
	locale: LocaleSource;
}

/**
 * Reads a repo's `docs/design-decisions.md` and adds a non-goal to it by pull request, so that a rejected
 * proposal is recorded without running a workflow.
 *
 * @example
 *   const decisions = new DesignDecisions({ github, locale });
 *   await decisions.read("acme/app");
 *   const url = await decisions.addNonGoal({
 *     repo: "acme/app",
 *     heading: "チャット",
 *     line: "**通知をまとめない。** 1件ずつ見たいという声が多い",
 *     issueNumber: 12,
 *   });
 */
export class DesignDecisions {
	readonly #github: GitHubOperations;
	readonly #locale: LocaleSource;

	/**
	 * @param options `github` reaches the repos; `locale` is the thread's language, which a {@link NonGoalError}'s
	 *   message is written in.
	 */
	constructor(options: DesignDecisionsOptions) {
		this.#github = options.github;
		this.#locale = options.locale;
	}

	/**
	 * Returns the text of `repo`'s `docs/design-decisions.md` on its default branch, or `null` if the repo has no
	 * such file (or is empty).
	 *
	 * @throws {GitHubError} When GitHub refuses or cannot be reached, or the path is not a file.
	 */
	async read(repo: RepoName): Promise<string | null> {
		const file = await this.#github.readFile({
			repo,
			path: DESIGN_DECISIONS_PATH,
		});
		return file?.content ?? null;
	}

	/**
	 * Adds the non-goal `line` at the end of the `## heading` section of `repo`'s `docs/design-decisions.md`
	 * (adding the section at the end of the file if there is none, and the file, titled
	 * {@link DESIGN_DECISIONS_TITLE}, if the repo has none), on a new branch `non-goal/<issueNumber>` cut from the
	 * default branch, and opens a pull request into the default branch that closes issue `issueNumber`.
	 *
	 * A branch `non-goal/<issueNumber>` left by an earlier call that failed at the commit or the pull request is
	 * used as it is: the file on it is replaced by the default branch's with `line` added (not committed again if it
	 * already is that), and the pull request is opened from it.
	 *
	 * @param input `heading` is the text of a `##` heading, without the `##`. `line` is one line of the form
	 *   `**〜しない。** 理由`, with or without a leading `- `. `issueNumber` is the proposal's issue, closed when the
	 *   pull request is merged.
	 * @returns The pull request's URL.
	 * @throws {NonGoalError} When `heading`, `line` or `issueNumber` is not in that form; nothing is sent then.
	 * @throws {GitHubError} When GitHub refuses or cannot be reached: also when the file changed on the branch
	 *   between reading it and committing, or the branch already has an open pull request.
	 */
	async addNonGoal(input: {
		repo: RepoName;
		heading: string;
		line: string;
		issueNumber: number;
	}): Promise<string> {
		const words = nonGoalWords(this.#locale());
		if (!Number.isSafeInteger(input.issueNumber) || input.issueNumber <= 0) {
			throw new NonGoalError(words.issueNumberInvalid(input.issueNumber));
		}
		const heading = this.#heading(input.heading);
		const { line, statement } = this.#line(input.line);

		const file = await this.#github.readFile({
			repo: input.repo,
			path: DESIGN_DECISIONS_PATH,
		});
		const content = withNonGoal(file?.content ?? null, heading, line);
		const branch = `non-goal/${input.issueNumber}`;
		const title = `設計で採らなかった案に「${statement}」を足す`;
		let onBranch = file;
		if (!(await this.#cutBranch(input.repo, branch))) {
			onBranch = await this.#github.readFile({
				repo: input.repo,
				path: DESIGN_DECISIONS_PATH,
				ref: branch,
			});
		}
		if (onBranch?.content !== content) {
			await this.#github.commitFile({
				repo: input.repo,
				branch,
				path: DESIGN_DECISIONS_PATH,
				content,
				message: title,
				sha: onBranch?.sha ?? null,
			});
		}
		const pull = await this.#github.createPullRequest({
			repo: input.repo,
			head: branch,
			title,
			body: pullRequestBody({ heading, line, issueNumber: input.issueNumber }),
		});
		return pull.url;
	}

	/**
	 * Cuts `branch` from the default branch of `repo`.
	 *
	 * @returns `true` if it was cut, `false` if it already existed (GitHub answered 422).
	 * @throws {GitHubError} When GitHub refuses otherwise or cannot be reached.
	 */
	async #cutBranch(repo: RepoName, branch: string): Promise<boolean> {
		try {
			await this.#github.createBranch({ repo, branch });
			return true;
		} catch (error) {
			if (error instanceof GitHubError && error.status === 422) {
				return false;
			}
			throw error;
		}
	}

	/** Returns `heading` trimmed, or throws a {@link NonGoalError} if it is not the text of one `##` heading. */
	#heading(heading: string): string {
		const words = nonGoalWords(this.#locale());
		const trimmed = heading.trim();
		if (trimmed === "") {
			throw new NonGoalError(words.blankHeading);
		}
		if (/[\r\n]/.test(trimmed)) {
			throw new NonGoalError(words.headingNotOneLine);
		}
		// A heading passed with its `##` would be written as `## ## …` and never match the section it named.
		if (trimmed.startsWith("#")) {
			throw new NonGoalError(words.headingLevel);
		}
		return trimmed;
	}

	/**
	 * Returns `line` without its surrounding blanks or leading `- `, and its bold statement, or throws a
	 * {@link NonGoalError} if it is not one line of the form `**statement** reason`.
	 */
	#line(line: string): { line: string; statement: string } {
		const words = nonGoalWords(this.#locale());
		const trimmed = line.trim().replace(/^-\s+/, "");
		if (/[\r\n]/.test(trimmed)) {
			throw new NonGoalError(words.lineNotOneLine);
		}
		const form = /^\*\*([^*]*[^*\s][^*]*)\*\*\s*\S/.exec(trimmed);
		if (form === null) {
			throw new NonGoalError(words.lineForm);
		}
		return { line: trimmed, statement: form[1].trim() };
	}
}

/**
 * Returns `content` (a `docs/design-decisions.md`, or `null` for none) with `- line` added after the last
 * non-blank line of its `## heading` section. A file without that section gets it at its end; no file, or a
 * blank one, becomes {@link DESIGN_DECISIONS_TITLE} with that one section. The file's line endings are kept.
 *
 * @param heading The heading's text, without `##`, as {@link DesignDecisions.addNonGoal} checked it.
 * @param line The non-goal, without a leading `- `.
 */
export function withNonGoal(
	content: string | null,
	heading: string,
	line: string,
): string {
	const bullet = `- ${line}`;
	if (content === null || content.trim() === "") {
		return [DESIGN_DECISIONS_TITLE, "", `## ${heading}`, "", bullet, ""].join(
			"\n",
		);
	}
	const eol = content.includes("\r\n") ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	const section = findSection(lines, heading);
	if (section === null) {
		while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
			lines.pop();
		}
		lines.push("", `## ${heading}`, "", bullet, "");
		return lines.join(eol);
	}
	let last = section.start;
	for (let i = section.start + 1; i < section.end; i++) {
		if (lines[i].trim() !== "") {
			last = i;
		}
	}
	if (last === section.start) {
		const inserted = ["", bullet];
		// Without a blank line the next heading would follow the bullet directly.
		if (section.end === section.start + 1 && section.end < lines.length) {
			inserted.push("");
		}
		lines.splice(section.start + 1, 0, ...inserted);
	} else {
		lines.splice(last + 1, 0, bullet);
	}
	return lines.join(eol);
}

/**
 * Returns the index of the `## heading` line in `lines` and the index of the line that ends its section (the
 * next `#` or `##` heading, or `lines.length`), or `null` if there is no such heading. Lines inside fenced code
 * blocks are not headings.
 */
function findSection(
	lines: string[],
	heading: string,
): { start: number; end: number } | null {
	let start: number | null = null;
	let fenced = false;
	for (let i = 0; i < lines.length; i++) {
		const text = lines[i];
		if (/^\s{0,3}(```|~~~)/.test(text)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) {
			continue;
		}
		if (!/^#{1,2}(\s|$)/.test(text)) {
			continue;
		}
		if (start !== null) {
			return { start, end: i };
		}
		if (/^##\s/.test(text) && text.slice(2).trim() === heading) {
			start = i;
		}
	}
	return start === null ? null : { start, end: lines.length };
}

/** Returns the body of the pull request that adds `line` under `heading` and closes issue `issueNumber`. */
function pullRequestBody(input: {
	heading: string;
	line: string;
	issueNumber: number;
}): string {
	return [
		`\`${DESIGN_DECISIONS_PATH}\` の「${input.heading}」に、提案 #${input.issueNumber} を採らなかった理由を 1 行足す。`,
		"",
		`- ${input.line}`,
		"",
		`Closes #${input.issueNumber}`,
		"",
	].join("\n");
}
