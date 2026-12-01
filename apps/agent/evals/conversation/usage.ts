import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../../src/conversation/conversation";
import {
	costAtPrice,
	type ModelPrice,
	priceOf,
} from "../../src/metrics/pricing";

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

export type { ModelPrice };
export { priceOf as modelPrice };

/**
 * Returns the approximate cost of `usage` in US dollars at `price`, or `null` when the price is unknown.
 * The price comes from `src/metrics/pricing.ts` unless the caller overrides it.
 */
export function usageCost(
	usage: TokenUsage,
	price: ModelPrice | null,
): number | null {
	if (price === null) {
		return null;
	}
	return costAtPrice(
		{
			model: "",
			inputTokens: usage.input,
			outputTokens: usage.output,
			cacheReadTokens: usage.cacheRead,
			cacheWriteTokens: usage.cacheWrite,
		},
		price,
	);
}
