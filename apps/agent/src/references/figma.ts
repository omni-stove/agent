import { defaultLocale, type LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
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

const MESSAGES = {
	notConfigured: "Figma はまだ設定されていません",
	unsupportedUrl:
		"Figma のデザインファイルのリンク（figma.com/design/... か figma.com/file/...）を渡してください",
	noNode: "Figma でフレームを選び、リンクをコピーして貼ってください",
	badToken:
		"Figma の token が通りませんでした。管理者に FIGMA_TOKEN が有効か確かめてもらってください",
	forbidden:
		"FIGMA_TOKEN の持ち主にこの Figma のファイルを見る権限がないため読めません。ファイルをその人に共有してください",
	fileNotFound:
		"その Figma のファイルが見つからないか、FIGMA_TOKEN の持ち主が見られないため読めません。リンクを確かめてください",
	nodeNotFound:
		"そのフレームがファイルに見つかりません。削除されたかもしれません。Figma でフレームを選び直し、リンクをコピーして貼ってください",
	notRendered:
		"Figma がこのフレームを画像にできませんでした。非表示や空のフレームでないか確かめてください",
	rateLimited:
		"Figma の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
	unreachable:
		"Figma に接続できませんでした。しばらくしてからやり直してください",
	tooLarge:
		"フレームの画像が 10MB を超えるため読めません。もっと小さいフレームを選んでリンクを渡してください",
};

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
 *
 * Needs the token scope `file_content:read`.
 */
export class FigmaReferenceReader implements SourceReader {
	readonly sourceName = "Figma のフレーム";
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is `FIGMA_TOKEN`; empty or unset, links are still taken and refused as not set up.
	 *   `fetch` defaults to the global one; tests pass a fake Figma API. `locale` is the language of the reasons
	 *   it throws; defaults to `ja`.
	 */
	constructor(deps: {
		token: string | undefined;
		fetch?: typeof fetch;
		locale?: LocaleSource;
	}) {
		this.#token = deps.token?.trim() ?? "";
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale ?? defaultLocale;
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
		const { fileKey, nodeId } = parseFigmaUrl(url);
		if (this.#token === "") {
			throw new ReferenceReadError(MESSAGES.notConfigured);
		}
		const key = encodeURIComponent(fileKey);
		const nodes = await this.#json<FigmaNodes>(
			`files/${key}/nodes?${new URLSearchParams({ ids: nodeId, depth: "1" })}`,
		);
		const node = nodes.nodes?.[nodeId];
		if (node === null || node === undefined) {
			throw new ReferenceReadError(MESSAGES.nodeNotFound);
		}
		const images = await this.#json<FigmaImages>(
			`images/${key}?${new URLSearchParams({ ids: nodeId, format: "png", scale: "2" })}`,
		);
		const imageUrl = images.images?.[nodeId];
		if (typeof imageUrl !== "string" || !imageUrl.startsWith("https://")) {
			console.warn(
				`Figma images rendered nothing for ${fileKey} ${nodeId}: ${images.err ?? ""}`.trim(),
			);
			throw new ReferenceReadError(MESSAGES.notRendered);
		}
		return {
			title: `Figma: ${nameOr(nodes.name)} / ${nameOr(node.document?.name)}`,
			url: url.trim(),
			contentType: "image/png",
			body: await this.#download(imageUrl),
		};
	}

	async #json<T>(path: string): Promise<T> {
		const name = apiName(path);
		let response: Response;
		try {
			response = await this.#fetch(`${FIGMA_API}${path}`, {
				headers: { "X-Figma-Token": this.#token },
			});
		} catch (error) {
			console.error(`Figma ${name} could not be called`, error);
			throw new ReferenceReadError(MESSAGES.unreachable);
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			console.warn(
				`Figma ${name} failed: ${response.status} ${reason ?? ""}`.trim(),
			);
			throw new ReferenceReadError(messageFor(response.status, reason));
		}
		try {
			return (await response.json()) as T;
		} catch {
			console.error(`Figma ${name} answered without JSON`);
			throw new ReferenceReadError(
				`Figma の API が応答しませんでした（${response.status}）。しばらくしてからやり直してください`,
			);
		}
	}

	/** Downloads the rendered image from the URL Figma answered, which is signed and takes no token. */
	async #download(imageUrl: string): Promise<Uint8Array> {
		let response: Response;
		try {
			response = await this.#fetch(imageUrl);
		} catch (error) {
			console.error("Figma's rendered image could not be downloaded", error);
			throw new ReferenceReadError(MESSAGES.unreachable);
		}
		if (!response.ok) {
			await response.body?.cancel();
			console.warn(
				`Figma's rendered image could not be downloaded: ${response.status}`,
			);
			throw new ReferenceReadError(
				`Figma の画像を取得できませんでした（${response.status}）。しばらくしてからやり直してください`,
			);
		}
		const length = Number(response.headers.get("Content-Length"));
		if (Number.isFinite(length) && length > MAX_BYTES) {
			await response.body?.cancel();
			throw new ReferenceReadError(MESSAGES.tooLarge);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		// The storage does not always send `Content-Length`, so the download itself is checked as well.
		if (bytes.byteLength > MAX_BYTES) {
			throw new ReferenceReadError(MESSAGES.tooLarge);
		}
		return bytes;
	}
}

/**
 * Returns the file key and the node ID (in the API's `12:345` form) a Figma frame link names. A branch's link
 * names the branch's own key, which is what the API reads it by.
 *
 * @throws {ReferenceReadError} If `url` is not a link to a design file, or names no node.
 */
export function parseFigmaUrl(url: string): {
	fileKey: string;
	nodeId: string;
} {
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(`${url} は URL として読めません`);
	}
	const match = isFigmaUrl(parsed) ? FILE_PATH.exec(parsed.pathname) : null;
	if (match === null) {
		throw new ReferenceReadError(MESSAGES.unsupportedUrl);
	}
	const nodeId = parsed.searchParams.get("node-id")?.trim() ?? "";
	if (!NODE_ID.test(nodeId)) {
		throw new ReferenceReadError(MESSAGES.noNode);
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

function messageFor(status: number, reason: string | undefined): string {
	if (status === 429) {
		return MESSAGES.rateLimited;
	}
	// Figma answers 403 both for a token it does not accept and for a file the token's owner cannot open, and
	// tells them apart only by `err`.
	if (status === 401 || (status === 403 && isTokenProblem(reason))) {
		return MESSAGES.badToken;
	}
	if (status === 403) {
		return MESSAGES.forbidden;
	}
	if (status === 404) {
		return MESSAGES.fileNotFound;
	}
	if (status >= 500) {
		return `Figma の API が応答しませんでした（${status}）。しばらくしてからやり直してください`;
	}
	return `Figma から読めませんでした（${status}${reason === undefined ? "" : `: ${reason}`}）`;
}

function isTokenProblem(reason: string | undefined): boolean {
	return reason !== undefined && /token|scope/i.test(reason);
}

/** Names the Figma API endpoint `path` calls, for the logs. */
function apiName(path: string): string {
	return path.startsWith("images/") ? "images" : "files.nodes";
}

function nameOr(name: string | undefined): string {
	const trimmed = name?.trim() ?? "";
	return trimmed === "" ? "無題" : trimmed;
}
