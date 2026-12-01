import type { ModelTokens } from "../types";

/** A model's list price in US dollars per million tokens. */
export interface ModelPrice {
	input: number;
	output: number;
}

/**
 * The list prices of the models the agent calls, by model ID without the date suffix. A model missing here is
 * recorded with a `null` cost, so add a model here before switching to it.
 */
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
	"claude-opus-5-5": { input: 5, output: 25 },
	"claude-sonnet-5-5": { input: 3, output: 15 },
	"claude-haiku-5-5": { input: 1, output: 5 },
	"claude-opus-4-5": { input: 5, output: 25 },
	"claude-opus-4-1": { input: 15, output: 75 },
	"claude-opus-4-0": { input: 15, output: 75 },
	"claude-sonnet-4-5": { input: 3, output: 15 },
	"claude-sonnet-4-0": { input: 3, output: 15 },
	"claude-haiku-4-5": { input: 1, output: 5 },
};

const CACHE_READ_RATE = 0.1;
// The conversation sets no `cache_control` with a 1-hour TTL, so every cache write is priced as a 5-minute one.
const CACHE_WRITE_RATE = 1.25;

/**
 * Returns the list price of `model`, accepting both the alias (`claude-haiku-4-5`) and the dated ID the API
 * reports (`claude-haiku-4-5-20251001`); `null` when the model is not in {@link MODEL_PRICES}.
 */
export function priceOf(model: string): ModelPrice | null {
	return (
		MODEL_PRICES[model] ?? MODEL_PRICES[model.replace(/-\d{8}$/, "")] ?? null
	);
}

/**
 * Estimates what `tokens` cost in US dollars from the model's list price, with cache reads at a tenth of the
 * input price and cache writes at 1.25 times it.
 *
 * @returns The cost, or `null` when the model's price is not known (the usage is then recorded without one).
 */
export function estimateCostUsd(tokens: ModelTokens): number | null {
	const price = priceOf(tokens.model);
	if (price === null) {
		return null;
	}
	return costAtPrice(tokens, price);
}

/**
 * Returns the cost of `tokens` in US dollars at `price`, whatever `tokens.model` is; for callers that
 * override the list price.
 */
export function costAtPrice(tokens: ModelTokens, price: ModelPrice): number {
	return (
		(tokens.inputTokens * price.input +
			tokens.cacheReadTokens * price.input * CACHE_READ_RATE +
			tokens.cacheWriteTokens * price.input * CACHE_WRITE_RATE +
			tokens.outputTokens * price.output) /
		1_000_000
	);
}
