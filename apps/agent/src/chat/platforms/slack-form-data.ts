/**
 * Stands in for `form-data` in the Worker bundle (wrangler.jsonc `alias`), where `@slack/web-api` builds the
 * multipart body of a file upload with it. A `FormData` that takes the calls the Slack client makes: `append` with a
 * Buffer and its filename, and `getHeaders`.
 */
export default class SlackFormData extends FormData {
	/** Adds a field; bytes become a file part named `options.filename`. */
	override append(
		name: string,
		value: string | number | boolean | Blob | Uint8Array,
		options?: string | { filename?: string },
	): void {
		if (value instanceof Uint8Array || value instanceof Blob) {
			const filename =
				typeof options === "string" ? options : options?.filename;
			super.append(
				name,
				value instanceof Blob ? value : new Blob([new Uint8Array(value)]),
				filename ?? name,
			);
			return;
		}
		super.append(name, String(value));
	}

	/** The headers the Slack client copies onto the request. */
	getHeaders(): Record<string, string> {
		// No boundary: axios drops a multipart type without one so that fetch writes its own, and with no type at all it
		// would send the body as urlencoded.
		return { "content-type": "multipart/form-data" };
	}
}
