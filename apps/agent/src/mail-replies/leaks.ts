import type { RepoName } from "../types";
import type { MailThread } from "./types";

// Data and document formats (csv, xlsx, pdf…) are left out: a reply may well name the file a customer sent or asks for.
const CODE_EXTENSIONS = [
	"ts",
	"tsx",
	"mts",
	"cts",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"py",
	"rb",
	"go",
	"rs",
	"java",
	"kt",
	"kts",
	"swift",
	"php",
	"cs",
	"cpp",
	"cc",
	"hpp",
	"scala",
	"sql",
	"sh",
	"bash",
	"ps1",
	"yml",
	"yaml",
	"toml",
	"ini",
	"env",
	"json",
	"lock",
	"vue",
	"svelte",
	"erb",
	"tf",
	"proto",
	"gradle",
	"xml",
	"jsonc",
].join("|");

const FILE_NAME = new RegExp(
	`(?<![\\w@/.-])(?:[\\w.-]+/)*[\\w-]+(?:\\.[\\w-]+)*\\.(?:${CODE_EXTENSIONS})(?![\\w.-]*\\w)`,
	"gi",
);

// Only known products: a capitalized source file (`AttendanceTable.vue`, `ExportService.ts`) must stay detected as a file.
const PRODUCT_NAME =
	/^(?:node|vue|next|nuxt|react|express|angular|ember|backbone|three|d3|chart|alpine|nest|deno|bun)\.js$/i;

// Only the directories repos are commonly laid out in: a bare `a/b` is as often "and/or" or "iOS/Android".
const SOURCE_PATH =
	/(?<![\w.-])(?:src|lib|apps|packages|internal|cmd|pkg|migrations|scripts|\.github)\/[\w./-]*[\w-]/gi;

const DOTFILE =
	/(?<![\w/.-])\.(?:env(?:\.[\w-]+)?|npmrc|netrc|htaccess|gitignore|dockerignore)\b/gi;

const CALL = /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\(\)/g;

const LINE_ANCHOR = /#L\d+(?:-L\d+)?\b|\bL\d+-L\d+\b/g;

const GITHUB = /\b(?:[\w-]+\.)*github(?:usercontent)?\.com\b[^\s)>\]」』"']*/gi;

const SECRETS: readonly RegExp[] = [
	/\bsk_(?:live|test)_\w+/,
	/\bsk-ant-[\w-]+/,
	/\bgh[pousr]_\w{20,}/,
	/\bgithub_pat_\w+/,
	/\bxox[abposr]-[\w-]+/,
	/\bAKIA[0-9A-Z]{16}\b/,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** The email addresses in a text, for {@link personalDetails}. */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/**
 * Finds what a reply body must not carry of the repo the investigation read: GitHub URLs, the repo's name, line anchors,
 * file names and paths of code, `name()` calls, the code names the investigation's answer quoted in backticks, and
 * values shaped like secrets.
 *
 * A file name, path, call or code name that the thread itself contains is allowed, as the reply may repeat what the
 * customer wrote; GitHub URLs, the repo's name and secrets never are.
 *
 * @param body The reply body to check.
 * @param context The thread replied to, the investigation's answer as it was stored (`null` when there was none), and
 *   the repo it read.
 * @returns What was found, one entry each, in the order found; a secret is named by its kind, not quoted. Empty when
 *   the body is clean.
 */
export function internalReferences(
	body: string,
	context: {
		thread: MailThread;
		investigationAnswer: string | null;
		repo: RepoName;
	},
): string[] {
	const threadText = context.thread.messages
		.map((message) => `${message.subject}\n${message.body}`)
		.join("\n")
		.toLowerCase();
	const found = new Set<string>();
	const unlessInThread = (text: string) => {
		if (!threadText.includes(text.toLowerCase())) {
			found.add(text);
		}
	};
	for (const match of body.matchAll(GITHUB)) {
		found.add(match[0]);
	}
	if (body.toLowerCase().includes(context.repo.toLowerCase())) {
		found.add(context.repo);
	}
	for (const match of body.matchAll(LINE_ANCHOR)) {
		found.add(match[0]);
	}
	for (const pattern of [FILE_NAME, SOURCE_PATH, DOTFILE, CALL]) {
		for (const match of body.matchAll(pattern)) {
			if (pattern === FILE_NAME && PRODUCT_NAME.test(match[0])) {
				continue;
			}
			unlessInThread(match[0]);
		}
	}
	for (const name of codeNames(context.investigationAnswer ?? "")) {
		if (containsWord(body, name)) {
			unlessInThread(name);
		}
	}
	for (const pattern of SECRETS) {
		if (pattern.test(body)) {
			found.add(`secret-like value (${pattern.source})`);
		}
	}
	return [...found];
}

/**
 * Finds the personal details a triage's summary or repo question must not carry: email addresses, and the display
 * names the thread's headers give (`"Taro Yamada" <taro@example.com>`) to the addresses outside the team. The team's
 * own addresses are taken to be those the message `messageId` was sent to (its To and Cc), whose names ("Acme
 * Support") the summary may well use.
 *
 * @returns What was found, one entry each; empty when there is none.
 */
export function personalDetails(
	text: string,
	thread: MailThread,
	messageId: string,
): string[] {
	const found = new Set<string>();
	for (const match of text.matchAll(EMAIL)) {
		found.add(match[0]);
	}
	const target = thread.messages.find((message) => message.id === messageId);
	const recipients = `${target?.to ?? ""},${target?.cc ?? ""}`;
	const senderDomain = (target?.from.match(EMAIL)?.[0] ?? "")
		.toLowerCase()
		.split("@")[1];
	const own = new Set(
		Array.from(recipients.matchAll(EMAIL), (match) =>
			match[0].toLowerCase(),
		).filter(
			(address) => !senderDomain || address.split("@")[1] !== senderDomain,
		),
	);
	const folded = text.replace(/\s+/g, "").toLowerCase();
	for (const name of displayNames(thread, own)) {
		if (folded.includes(name.replace(/\s+/g, "").toLowerCase())) {
			found.add(name);
		}
	}
	return [...found];
}

/**
 * Removes the links to GitHub from an investigation's answer before the model reads it: Markdown links to it, label
 * and all (the label is the file and its lines), and bare GitHub URLs.
 */
export function withoutGitHubLinks(answer: string): string {
	return answer.replace(GITHUB_LINK, "").replace(GITHUB_URL, "");
}

const GITHUB_LINK =
	/\[(?:[^\]\\]|\\.)*\]\(\s*https?:\/\/(?:[\w-]+\.)*github\.com[^)]*\)/gi;

const GITHUB_URL =
	/https?:\/\/(?:[\w-]+\.)*github(?:usercontent)?\.com[^\s)>\]]*/gi;

/**
 * The names in backticks of `answer` that look like code (camelCase, snake_case, dotted, `::` or called), which
 * the investigator quotes from the repo.
 */
function codeNames(answer: string): string[] {
	const names = new Set<string>();
	for (const match of answer.matchAll(/`([^`\n]+)`/g)) {
		const span = (match[1] ?? "").trim();
		for (const token of span.split(/\s+/)) {
			const name = token.replace(/\(\)$/, "").replace(/^[^\w$]+|[^\w$]+$/g, "");
			if (
				name.length >= 3 &&
				/[A-Za-z_]/.test(name) &&
				(/[a-z][A-Z]/.test(name) ||
					/\w_\w/.test(name) ||
					/\w[.:]+\w/.test(name))
			) {
				names.add(name);
			}
		}
	}
	return [...names];
}

function containsWord(text: string, word: string): boolean {
	const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "i").test(text);
}

/**
 * The display names of the From, To and Cc headers of `thread`, but those of the addresses in `own` (lowercased): two
 * characters or more when they have a letter outside ASCII (「山田」), four or more otherwise, as a short Latin name
 * ("IT", "Ops") is as often a plain word.
 */
function displayNames(thread: MailThread, own: ReadonlySet<string>): string[] {
	const names = new Set<string>();
	for (const message of thread.messages) {
		for (const header of [message.from, message.to, message.cc]) {
			for (const match of header.matchAll(DISPLAY_NAME)) {
				const name = (match[1] ?? match[2] ?? "").trim();
				const address = (match[3] ?? "").trim().toLowerCase();
				const least = /[^ -~\s]/.test(name) ? 2 : 4;
				if (
					[...name].length >= least &&
					!name.includes("@") &&
					!own.has(address)
				) {
					names.add(name);
				}
			}
		}
	}
	return [...names];
}

const DISPLAY_NAME = /(?:^|,)\s*(?:"([^"]*)"|([^,<"]*?))\s*<([^>]*)>/g;
