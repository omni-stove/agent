/**
 * Generates dist/feature-docs.ts: what the code says about each conversation tool, for `show_help` to answer how a
 * feature works. wrangler runs it before every bundle (`build.command` in wrangler.jsonc), so that a deployed Worker
 * holds the docs of its own code; `pnpm typecheck`, `pnpm test` and the evals run it first too.
 *
 * Input: the sources under src/. A JSDoc block that tells a user how a tool behaves, what limits it or who may use it
 * carries `@feature` with the tool's name, or several separated by commas, wherever in src/ the block is:
 *
 *     @feature reminder
 *
 * A constant such a block is on, or names in backticks or a `{@link}`, is given with its value, so a limit is named
 * rather than written out. Blocks about the wiring between modules are left without the tag.
 *
 * Output: a module that exports `FEATURE_DOCS` ({@link FeatureDocs}).
 *
 * Run with plain `node`: it imports nothing but Node's modules, so the exports below (used by feature-docs.test.ts)
 * live in this one file.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The docs of each tool by its name: one text per tagged JSDoc block, those of the file that builds it first. */
export type FeatureDocs = Record<string, string[]>;

const TOOLS_DIR = "conversation/tools/";

// `@param` and `@example` tell a caller in code how to call, which no user asks about.
const CALLER_TAGS = new Set(["param", "example", "feature"]);

/** A tagged JSDoc block as {@link taggedBlocks} reads it. */
interface TaggedBlock {
	/** The names after `@feature`. */
	tools: string[];
	/** The block's description, results and refusals, without JSDoc's markup. */
	text: string;
	/** The constant the block is on, or `null` when it is on anything else. */
	constant: string | null;
}

/** Returns the JSDoc blocks of `source` that carry `@feature`, in order. */
export function taggedBlocks(source: string): TaggedBlock[] {
	return [
		...source.matchAll(
			/^[ \t]*\/\*\*([\s\S]*?)\*\/(?:\n(?:export )?const ([A-Z][A-Z0-9_]*)\b)?/gm,
		),
	].flatMap(([, body = "", constant = null]) => {
		const [description = "", ...tags] = body
			.split("\n")
			.map((line) => line.replace(/^\s*\* ?/, "").trim())
			.join("\n")
			.split(/^@(?=[a-z])/m);
		const tools = tags.flatMap((tag) =>
			tag.startsWith("feature ")
				? tag
						.slice("feature ".length)
						.split(",")
						.map((name) => name.trim())
				: [],
		);
		if (tools.length === 0) {
			return [];
		}
		const kept = tags
			.filter((tag) => !CALLER_TAGS.has(/^[a-z]+/.exec(tag)?.[0] ?? ""))
			.map((tag) =>
				tag
					.replace(/^returns\s+/, "Result: ")
					.replace(/^throws\s+(\{[^}]*\}\s*)?/, "Refused or failed: ")
					.trim(),
			);
		return [
			{
				tools,
				constant,
				text: [description.trim(), ...kept]
					.join("\n")
					.replace(/\{@link ([^}\s]+)\}/g, "`$1`"),
			},
		];
	});
}

/** A top-level constant that holds a plain value, such as a limit. */
interface Constant {
	value: string;
	/** The comment above it, or an empty string. */
	comment: string;
}

function constantsOf(source: string): Map<string, Constant> {
	return new Map(
		[
			...source.matchAll(
				/((?:^(?:\/\/[^\n]*|\/\*\*(?:(?!\*\/)[\s\S])*\*\/)\n)*)^(?:export )?const ([A-Z][A-Z0-9_]*)(?:: [^=\n]+)? =\s*([^;{(`]+);/gm,
			),
		].map(([, comment = "", name = "", value = ""]) => [
			name,
			{
				value: value.replace(/\s+/g, " ").trim(),
				comment: comment
					.replace(/^\s*(?:\/\*\*|\*\/|\*|\/\/) ?|\*\/$/gm, "")
					.replace(/^@feature .*$/gm, "")
					.replace(/\{@link ([^}\s]+)\}/g, "`$1`")
					.replace(/\s+/g, " ")
					.trim(),
			},
		]),
	);
}

/**
 * Collects the docs of every conversation tool from the blocks tagged with its name.
 *
 * @param sources The text of each source file, by its path from src/ with `/` between the folders.
 * @returns Every tool a file in src/conversation/tools, or one named *-tool.ts, builds, with no docs when no block is
 *   tagged with it.
 * @throws If a tag names a tool no file builds, or a block names a constant that is not in its file and is in several
 *   others.
 */
export function featureDocs(sources: ReadonlyMap<string, string>): FeatureDocs {
	const builders = new Map<string, string>();
	const constants = new Map<string, Map<string, Constant>>();
	for (const [path, source] of sources) {
		constants.set(path, constantsOf(source));
		if (path.startsWith(TOOLS_DIR) || path.endsWith("-tool.ts")) {
			for (const [, name = ""] of source.matchAll(
				/^\t+name: "([a-z_]+)",$/gm,
			)) {
				builders.set(name, path);
			}
		}
	}

	const values = (names: Iterable<string>, path: string): string[] => {
		const found = new Map<string, string>();
		const add = (name: string, from: string) => {
			if (found.has(name)) {
				return;
			}
			const files = constants.get(from)?.has(name)
				? [from]
				: [...constants].flatMap(([file, held]) =>
						held.has(name) ? [file] : [],
					);
			if (files.length > 1) {
				throw new Error(
					`${name}, named in a @feature block of ${path}, is in ${files.join(", ")}`,
				);
			}
			const [file = ""] = files;
			const constant = constants.get(file)?.get(name);
			if (constant === undefined) {
				return;
			}
			const { value, comment } = constant;
			found.set(
				name,
				`${name} = ${value}${comment === "" ? "" : ` (${comment})`}`,
			);
			for (const [inner] of value
				.replace(/"[^"]*"/g, "")
				.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)) {
				add(inner, file);
			}
		};
		for (const name of names) {
			add(name, path);
		}
		return [...found.values()];
	};

	const blocks = [...sources].flatMap(([path, source]) =>
		taggedBlocks(source).map(({ tools, text, constant }) => {
			const unknown = tools.find((name) => !builders.has(name));
			if (unknown !== undefined) {
				throw new Error(
					`@feature ${unknown} in ${path}: no file builds that tool`,
				);
			}
			const named = [...text.matchAll(/`([A-Z][A-Z0-9_]*)`/g)].map(
				([, name = ""]) => name,
			);
			const held = values(
				constant === null ? named : [constant, ...named],
				path,
			);
			return {
				path,
				tools,
				text: held.length === 0 ? text : `${text}\n\n${held.join("\n")}`,
			};
		}),
	);
	return Object.fromEntries(
		[...builders].map(([name, builder]) => {
			const about = blocks.filter(({ tools }) => tools.includes(name));
			return [
				name,
				[
					...about.filter(({ path }) => path === builder),
					...about.filter(({ path }) => path !== builder),
				].map(({ text }) => text),
			];
		}),
	);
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
			`export const FEATURE_DOCS: Record<string, string[]> = ${JSON.stringify(featureDocs(sources), null, "\t")};`,
			"",
		].join("\n"),
	);
}
