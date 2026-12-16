import type { Locale, LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
import { type ReferenceWords, referenceWords } from "./messages";
import {
	ReferenceReadError,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

const FIGMA_API = "https://api.figma.com/v1/";
// The same limit as the Google reader's, so every image or PDF the planner is given fits one bound.
const MAX_BYTES = 10 * 1024 * 1024;
const FILE_PATH =
	/^\/(?:design|file)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?(?:\/|$)/;
// Links write a node ID with `-` for `:` (`12-345`); older links and instance sublayers (`I12:3;45:6`) keep
// `:` and `;`.
const NODE_ID = /^I?\d+[-:]\d+(?:;I?\d+[-:]\d+)*$/;

/** `GET /v1/files/:key/nodes`, with only what is read. */
interface FigmaNodes {
	name?: string;
	nodes?: Record<string, { document?: { name?: string } } | null>;
}

/** `GET /v1/images/:key`: each requested node's rendered image URL, `null` when it could not be rendered. */
interface FigmaImages {
	err?: string | null;
	images?: Record<string, string | null>;
}

/**
 * Reads one frame of a Figma design file from its link (`https://www.figma.com/design/<key>/...?node-id=...`
 * or `/file/<key>/...`, with `/branch/<key>` for a branch) as a PNG rendered at 2x, with `FIGMA_TOKEN`.
 *
 * The token is a read-only personal access token, so what its owner can open in Figma is what can be read:
 * whether the requester can open the file is not checked. A link without `node-id` (a whole file) is refused,
 * because a file renders as one image per frame and the planner needs the one being discussed.
 * An image over {@link MAX_BYTES} is refused.
 *
 * Needs the token scope `file_content:read`.
 *
 * @feature fetch_reference
 */
export class FigmaReferenceReader implements SourceReader {
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is `FIGMA_TOKEN`; empty or unset, links are still taken and refused as not set up.
	 *   `fetch` defaults to the global one; tests pass a fake Figma API. `locale` is the language of the reasons
	 *   it throws and of the snapshot's title.
	 */
	constructor(deps: {
		token: string | undefined;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#token = deps.token?.trim() ?? "";
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale;
	}

	get sourceName(): string {
		return this.#words().figma.sourceName;
	}

	#words(): ReferenceWords {
		return referenceWords(this.#locale());
	}

	/**
	 * Returns whether `url` is on `figma.com`, so that links to a whole file, a prototype or FigJam are refused
	 * by {@link read} with what to pass instead.
	 */
	handles(url: URL): boolean {
		return isFigmaUrl(url);
	}

	/**
	 * Renders the frame the link points to as a PNG, titled `Figma: <file name> / <frame name>`.
	 *
	 * @throws {ReferenceReadError} When the link names no design file or no node, `FIGMA_TOKEN` is not set or
	 *   not accepted, its owner cannot open the file, the node is not in the file or cannot be rendered, the
	 *   image is over 10MB, or Figma refuses or fails.
	 */
	async read(url: string, _requester: ChatUser): Promise<ReferenceSnapshot> {
		const words = this.#words();
		const { fileKey, nodeId } = parseFigmaUrl(url, this.#locale());
		if (this.#token === "") {
			throw new ReferenceReadError(words.notConfigured("Figma"));
		}
		const key = encodeURIComponent(fileKey);
		const nodes = await this.#json<FigmaNodes>(
			`files/${key}/nodes?${new URLSearchParams({ ids: nodeId, depth: "1" })}`,
		);
		const node = nodes.nodes?.[nodeId];
		if (node === null || node === undefined) {
			throw new ReferenceReadError(words.figma.nodeNotFound);
		}
		const images = await this.#json<FigmaImages>(
			`images/${key}?${new URLSearchParams({ ids: nodeId, format: "png", scale: "2" })}`,
		);
		const imageUrl = images.images?.[nodeId];
		if (typeof imageUrl !== "string" || !imageUrl.startsWith("https://")) {
			console.warn(
				`Figma images rendered nothing for ${fileKey} ${nodeId}: ${images.err ?? ""}`.trim(),
			);
			throw new ReferenceReadError(words.figma.notRendered);
		}
		return {
			title: `Figma: ${nameOr(nodes.name, words)} / ${nameOr(node.document?.name, words)}`,
			url: url.trim(),
			contentType: "image/png",
			body: await this.#download(imageUrl),
		};
	}

	async #json<T>(path: string): Promise<T> {
		const words = this.#words();
		const name = apiName(path);
		let response: Response;
		try {
			response = await this.#fetch(`${FIGMA_API}${path}`, {
				headers: { "X-Figma-Token": this.#token },
			});
		} catch (error) {
			console.error(`Figma ${name} could not be called`, error);
			throw new ReferenceReadError(words.unreachable("Figma"));
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			console.warn(
				`Figma ${name} failed: ${response.status} ${reason ?? ""}`.trim(),
			);
			throw new ReferenceReadError(messageFor(response.status, reason, words));
		}
		try {
			return (await response.json()) as T;
		} catch {
			console.error(`Figma ${name} answered without JSON`);
			throw new ReferenceReadError(words.noAnswer("Figma", response.status));
		}
	}

	/** Downloads the rendered image from the URL Figma answered, which is signed and takes no token. */
	async #download(imageUrl: string): Promise<Uint8Array> {
		const words = this.#words();
		let response: Response;
		try {
			response = await this.#fetch(imageUrl);
		} catch (error) {
			console.error("Figma's rendered image could not be downloaded", error);
			throw new ReferenceReadError(words.unreachable("Figma"));
		}
		if (!response.ok) {
			await response.body?.cancel();
			console.warn(
				`Figma's rendered image could not be downloaded: ${response.status}`,
			);
			throw new ReferenceReadError(words.figma.imageFailed(response.status));
		}
		const length = Number(response.headers.get("Content-Length"));
		if (Number.isFinite(length) && length > MAX_BYTES) {
			await response.body?.cancel();
			throw new ReferenceReadError(words.figma.tooLarge);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		// The storage does not always send `Content-Length`, so the download itself is checked as well.
		if (bytes.byteLength > MAX_BYTES) {
			throw new ReferenceReadError(words.figma.tooLarge);
		}
		return bytes;
	}
}

/**
 * Returns the file key and the node ID (in the API's `12:345` form) a Figma frame link names. A branch's link
 * names the branch's own key, which is what the API reads it by.
 *
 * @param locale The language of the error's reason.
 * @throws {ReferenceReadError} If `url` is not a link to a design file, or names no node.
 */
export function parseFigmaUrl(
	url: string,
	locale: Locale,
): {
	fileKey: string;
	nodeId: string;
} {
	const words = referenceWords(locale);
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(words.notUrl(url));
	}
	const match = isFigmaUrl(parsed) ? FILE_PATH.exec(parsed.pathname) : null;
	if (match === null) {
		throw new ReferenceReadError(words.figma.unsupportedUrl);
	}
	const nodeId = parsed.searchParams.get("node-id")?.trim() ?? "";
	if (!NODE_ID.test(nodeId)) {
		throw new ReferenceReadError(words.figma.noNode);
	}
	return {
		fileKey: match[2] ?? match[1],
		nodeId: nodeId.replaceAll("-", ":"),
	};
}

function isFigmaUrl(url: URL): boolean {
	return (
		url.protocol === "https:" &&
		(url.hostname === "figma.com" || url.hostname === "www.figma.com")
	);
}

/**
 * Returns the reason in a Figma error body, which is `{ status, err }` on most endpoints and
 * `{ error: true, status, message }` on newer ones.
 */
async function errorReason(response: Response): Promise<string | undefined> {
	try {
		const body = (await response.json()) as {
			err?: unknown;
			message?: unknown;
		};
		const reason = typeof body.err === "string" ? body.err : body.message;
		return typeof reason === "string" && reason !== "" ? reason : undefined;
	} catch {
		return undefined;
	}
}

function messageFor(
	status: number,
	reason: string | undefined,
	words: ReferenceWords,
): string {
	if (status === 429) {
		return words.rateLimited("Figma");
	}
	// Figma answers 403 both for a token it does not accept and for a file the token's owner cannot open, and
	// tells them apart only by `err`.
	if (status === 401 || (status === 403 && isTokenProblem(reason))) {
		return words.figma.badToken;
	}
	if (status === 403) {
		return words.figma.forbidden;
	}
	if (status === 404) {
		return words.figma.fileNotFound;
	}
	if (status >= 500) {
		return words.noAnswer("Figma", status);
	}
	return words.figma.failed(status, reason);
}

function isTokenProblem(reason: string | undefined): boolean {
	return reason !== undefined && /token|scope/i.test(reason);
}

/** Names the Figma API endpoint `path` calls, for the logs. */
function apiName(path: string): string {
	return path.startsWith("images/") ? "images" : "files.nodes";
}

function nameOr(name: string | undefined, words: ReferenceWords): string {
	const trimmed = name?.trim() ?? "";
	return trimmed === "" ? words.untitled : trimmed;
}
