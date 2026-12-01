import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../../src/conversation/conversation";

/** Token counts summed over Messages API responses. */
export interface TokenUsage {
	input: number;
	output: number;
	/** Input tokens written to the prompt cache. */
	cacheWrite: number;
	/** Input tokens read from the prompt cache. */
	cacheRead: number;
	/** How many Messages API calls returned. */
	calls: number;
}

/** Returns a {@link TokenUsage} of zero. */
export function noUsage(): TokenUsage {
	return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, calls: 0 };
}

/** Returns the sum of `usages`. */
export function addUsage(...usages: readonly TokenUsage[]): TokenUsage {
	const total = noUsage();
	for (const usage of usages) {
		total.input += usage.input;
		total.output += usage.output;
		total.cacheWrite += usage.cacheWrite;
		total.cacheRead += usage.cacheRead;
		total.calls += usage.calls;
	}
	return total;
}

/** What {@link meteredMessages} saw during one turn. */
export interface MeteredTurn {
	client: MessagesClient;
	/** The tokens of the responses so far. */
	usage: TokenUsage;
	/** The requests sent, in order, as sent. */
	requests: Anthropic.Messages.MessageCreateParamsNonStreaming[];
	/** The errors the Messages API threw, in order; the conversation turns them into a fixed reply. */
	errors: unknown[];
}

/**
 * Wraps a {@link MessagesClient} to add up `response.usage` of every call and keep the requests and the errors,
 * for one turn of the eval. Build one per turn and give `client` to the conversation.
 */
export function meteredMessages(inner: MessagesClient): MeteredTurn {
	const turn: MeteredTurn = {
		client: {
			async create(params) {
				turn.requests.push(params);
				let response: Anthropic.Messages.Message;
				try {
					response = await inner.create(params);
				} catch (error) {
					turn.errors.push(error);
					throw error;
				}
				const { usage } = response;
				turn.usage.input += usage.input_tokens;
				turn.usage.output += usage.output_tokens;
				turn.usage.cacheWrite += usage.cache_creation_input_tokens ?? 0;
				turn.usage.cacheRead += usage.cache_read_input_tokens ?? 0;
				turn.usage.calls += 1;
				return response;
			},
		},
		usage: noUsage(),
		requests: [],
		errors: [],
	};
	return turn;
}

/** US dollars per million tokens. */
export interface ModelPrice {
	input: number;
	output: number;
}

// The list prices per million tokens at the time of writing; update them when the price list changes. Cache
// writes (5-minute TTL) cost 1.25 times the input price and cache reads 0.1 times.
const PRICES: Readonly<Record<string, ModelPrice>> = {
	"claude-haiku-5-5": { input: 1, output: 5 },
	"claude-sonnet-5-5": { input: 3, output: 15 },
	"claude-opus-5-5": { input: 5, output: 25 },
};
const CACHE_WRITE_RATE = 1.25;
const CACHE_READ_RATE = 0.1;

/** Returns the price of `model`, or `null` if the eval does not know it. */
export function modelPrice(model: string): ModelPrice | null {
	return PRICES[model] ?? null;
}

/**
 * Returns the approximate cost of `usage` in US dollars at `price`, or `null` when the price is unknown.
 */
export function usageCost(
	usage: TokenUsage,
	price: ModelPrice | null,
): number | null {
	if (price === null) {
		return null;
	}
	const perToken = (dollarsPerMillion: number) => dollarsPerMillion / 1_000_000;
	return (
		usage.input * perToken(price.input) +
		usage.cacheWrite * perToken(price.input * CACHE_WRITE_RATE) +
		usage.cacheRead * perToken(price.input * CACHE_READ_RATE) +
		usage.output * perToken(price.output)
	);
}
