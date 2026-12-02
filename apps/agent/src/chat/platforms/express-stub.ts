/**
 * Stands in for `express` in the Worker bundle (wrangler.jsonc `alias`). `@microsoft/teams.apps`, which the
 * Teams adapter uses, requires express for its own HTTP server (`ExpressAdapter`, `HttpPlugin`). It builds that
 * server only when the App is given no `httpServerAdapter`, and `@chat-adapter/teams` always passes its own, so
 * express is never called here.
 *
 * Exports a default that throws when called, so a path that does reach express fails loudly.
 */
export default function express(): never {
	throw new Error(
		"express is not bundled into this Worker; give the Teams App an httpServerAdapter",
	);
}
