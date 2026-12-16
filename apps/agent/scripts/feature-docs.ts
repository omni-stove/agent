/**
 * Generates dist/feature-docs.ts: what the code says about each conversation tool, for `show_help` to answer how a
 * feature works. wrangler runs it before every bundle (`build.command` in wrangler.jsonc), so that a deployed Worker
 * holds the docs of its own code; `pnpm typecheck`, `pnpm test` and the evals run it first too.
 *
 * Input: the sources under src/. A tool's docs are those of the file that builds it (in src/conversation/tools, or
 * named *-tool.ts), of the files in src/conversation/tools it imports, directly or not, of the modules elsewhere in
 * src/ those import directly, and of those in {@link INJECTED}. From each are taken its JSDoc, each block with the
 * declaration it is on, and its top-level constants that hold a plain value, such as limits.
 *
 * Output: a module that exports `FEATURE_DOCS` ({@link FeatureDocs}).
 *
 * Run with plain `node`: it imports nothing but Node's modules, so the exports below (used by feature-docs.test.ts)
 * live in this one file.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/** The docs the Worker holds. */
export interface FeatureDocs {
	/** The docs of each source file, by its path from src/. */
	files: Record<string, string>;
	/** The files whose docs tell about each tool, by the tool's name, the one that builds it first. */
	tools: Record<string, string[]>;
}

const TOOLS_DIR = "conversation/tools/";

// These are shared by most tools or hold only wording, and would bury what is about the tool asked about.
const SHARED =
	/(^types|^tools|^i18n\/.*|^users\/.*|^channels\/.*|^agents\/.*|^github\/.*|^questions\/.*|^references\/types|^conversation\/[^/]*|messages|\/store|\/credentials|^conversation\/tools\/(show-help|steps|unavailable-tool))\.ts$/;

/**
 * The files that tell about a tool though nothing imports them from it: what it reads through comes in as a
 * dependency, or a scheduled job or webhook does part of the feature.
 */
const INJECTED: Record<string, readonly string[]> = {
	read_this_thread: [
		"chat-history/slack.ts",
		"chat-history/discord.ts",
		"chat-history/teams.ts",
		"microsoft/meeting-transcripts.ts",
		"microsoft/copilot-notes.ts",
	],
	search_messages: ["chat-search/slack.ts", "chat-search/discord.ts"],
	list_pull_requests: [
		"pulls/digest.ts",
		"pulls/merged-gist.ts",
		"pulls/stall-notices.ts",
	],
	proposal: ["proposals/dispatch.ts", "proposals/expire.ts"],
	booking: ["bookings/reminder.ts"],
	set_disabled_tools: ["conversation/tool-groups.ts"],
};

/**
 * Returns the docs of one source file: its JSDoc blocks in order, each after the first line of the declaration it is
 * on, then its top-level constants in capitals that hold a plain value, with the comment above them.
 *
 * @returns The docs as text, or an empty string when the file has neither.
 */
export function docsOf(source: string): string {
	const blocks = [
		...source.matchAll(/^[ \t]*\/\*\*([\s\S]*?)\*\/[ \t]*\n([^\n]*)/gm),
	].map(([, body = "", declaration = ""]) => {
		const text = body
			.split("\n")
			.map((line) => line.replace(/^\s*\* ?/, "").trim())
			.join("\n")
			.trim();
		return `${declaration.trim().replace(/\s*[{(]$/, "")}\n${text}`;
	});
	const constants = [
		...source.matchAll(
			/^((?:\/\/[^\n]*\n)*)(?:export )?const ([A-Z][A-Z0-9_]*)(?:: [^=\n]+)? =\s*([^;{[(`]+);/gm,
		),
	].map(([, comment = "", name, value = ""]) =>
		[
			`${name} = ${value.replace(/\s+/g, " ").trim()}`,
			...comment
				.split("\n")
				.filter((line) => line !== "")
				.map((line) => line.replace(/^\/\/ ?/, "")),
		].join("\n"),
	);
	return [...blocks, ...constants].join("\n\n");
}

/**
 * Collects the docs of every conversation tool.
 *
 * @param sources The text of each source file, by its path from src/ with `/` between the folders.
 * @param injected The files to add to a tool's; defaults to {@link INJECTED}.
 * @throws If a file of `injected` is not in `sources`, or its tool is not built by any file.
 */
export function featureDocs(
	sources: ReadonlyMap<string, string>,
	injected = INJECTED,
): FeatureDocs {
	const docs: FeatureDocs = { files: {}, tools: {} };
	for (const [path, source] of sources) {
		if (!path.startsWith(TOOLS_DIR) && !path.endsWith("-tool.ts")) {
			continue;
		}
		const names = new Set(
			[...source.matchAll(/^\t+name: "([a-z_]+)",$/gm)].map(
				([, name = ""]) => name,
			),
		);
		if (names.size === 0) {
			continue;
		}
		for (const name of names) {
			const files = new Set([
				...filesAbout(path, sources),
				...(injected[name] ?? []),
			]);
			docs.tools[name] = [...files].filter((file) => {
				const source = sources.get(file);
				if (source === undefined) {
					throw new Error(`${file}, listed for ${name}, is not in src/`);
				}
				docs.files[file] ??= docsOf(source);
				return docs.files[file] !== "";
			});
		}
	}
	for (const name of Object.keys(injected)) {
		if (docs.tools[name] === undefined) {
			throw new Error(`no file builds the tool ${name}`);
		}
	}
	return docs;
}

function filesAbout(
	entry: string,
	sources: ReadonlyMap<string, string>,
): string[] {
	const found = [entry];
	for (const path of found) {
		if (path !== entry && !path.startsWith(TOOLS_DIR)) {
			continue;
		}
		for (const [, target = ""] of (sources.get(path) ?? "").matchAll(
			/from "(\.[^"]+)"/g,
		)) {
			const file = `${normalize(join(dirname(path), target)).replaceAll("\\", "/")}.ts`;
			if (sources.has(file) && !SHARED.test(file) && !found.includes(file)) {
				found.push(file);
			}
		}
	}
	return found;
}

if (import.meta.main) {
	const src = join(import.meta.dirname, "../src");
	const output = join(import.meta.dirname, "../dist/feature-docs.ts");
	const sources = new Map(
		readdirSync(src, { recursive: true, encoding: "utf8" })
			.map((path) => path.replaceAll("\\", "/"))
			.filter(
				(path) =>
					path.endsWith(".ts") && !/\.(test|test-helper|d)\.ts$/.test(path),
			)
			.sort()
			.map((path) => [path, readFileSync(join(src, path), "utf8")]),
	);
	mkdirSync(dirname(output), { recursive: true });
	writeFileSync(
		output,
		[
			"// Generated by scripts/feature-docs.ts from the JSDoc in src/. Do not edit by hand: change the JSDoc.",
			`export const FEATURE_DOCS: { files: Record<string, string>; tools: Record<string, string[]> } = ${JSON.stringify(featureDocs(sources), null, "\t")};`,
			"",
		].join("\n"),
	);
}
