/**
 * Writes an empty case for the conversation eval: `make eval-case-conversation <name> [aspect]` creates
 * apps/agent/evals/conversation/cases/<name>.json with every field of a case, to fill in from a failure seen in
 * operation (see evals/README.md). `name` is lower-case letters, digits and hyphens; `aspect` one of
 * aspects.json, or left blank in the file when omitted. An existing file is never overwritten.
 *
 * Run with plain `node`: it imports nothing but Node's modules.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function main(): number {
	const [name, aspect, ...rest] = process.argv.slice(2);
	const aspects = Object.keys(
		JSON.parse(readFileSync(join(import.meta.dirname, "aspects.json"), "utf8")),
	);
	if (name === undefined || rest.length > 0 || !NAME.test(name)) {
		console.error(
			"使い方: make eval-case-conversation <name> [aspect]（name は小文字・数字・ハイフン、例: qd-both-open-ambiguous）",
		);
		return 2;
	}
	if (aspect !== undefined && !aspects.includes(aspect)) {
		console.error(
			`知らない観点です: ${aspect}（${aspects.join(", ")} のどれか）`,
		);
		return 2;
	}
	const path = join(import.meta.dirname, "cases", `${name}.json`);
	if (existsSync(path)) {
		console.error(`${relative(process.cwd(), path)} はもうあります`);
		return 1;
	}
	const template = {
		aspect: aspect ?? "",
		note: "",
		input: {
			registered: true,
			channel_bound: true,
			request: null,
			open_questions: [],
			open_decisions: [],
			issues: [],
			bookings: [],
			posts: [""],
		},
		expect: {
			calls: [],
			reply: {},
		},
	};
	writeFileSync(path, `${JSON.stringify(template, null, "\t")}\n`);
	console.log(
		`${relative(process.cwd(), path)} を作りました。書き方は apps/agent/evals/README.md を見てください`,
	);
	return 0;
}

process.exitCode = main();
