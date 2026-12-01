import { TableCheckAdapter } from "./tablecheck";
import type { SiteAdapter } from "./types";

/** Every site errand can operate. A store URL that none of them matches is handed off as `unsupported_site`. */
export const SITE_ADAPTERS: readonly SiteAdapter[] = [
	new TableCheckAdapter(),
];

/**
 * Picks the adapter for the store page at `url` from `adapters` (the first that matches).
 *
 * @returns The adapter, or `null` when `url` is not a valid URL or no adapter matches it.
 */
export function adapterFor(
	url: string,
	adapters: readonly SiteAdapter[] = SITE_ADAPTERS,
): SiteAdapter | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	return adapters.find((adapter) => adapter.matches(parsed)) ?? null;
}
