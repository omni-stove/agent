import type Anthropic from "@anthropic-ai/sdk";
import type { ConversationTool, ModelId } from "./types";

/** The model the conversation runs on unless a tool asks for another. */
export const DEFAULT_CONVERSATION_MODEL: ModelId = "claude-haiku-5-5";

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * The set of tools offered to the conversation model, and the model to use after each of them.
 *
 * Build one per conversation turn: `new ToolRegistry().register(reference).register(answerQuestion)`.
 * Pass {@link definitions} as the request's `tools`, look a `tool_use` block up with {@link get}, and pick the
 * model of the follow-up request with {@link modelAfter}.
 */
export class ToolRegistry {
	readonly #tools = new Map<string, ConversationTool>();

	/** @param defaultModel The model used when no called tool overrides it. */
	constructor(readonly defaultModel: ModelId = DEFAULT_CONVERSATION_MODEL) {}

	/**
	 * Adds a tool and returns the registry, so calls can be chained.
	 *
	 * @throws If the name is not valid for the Messages API, or a tool with that name is already registered.
	 */
	register<Input, Output>(tool: ConversationTool<Input, Output>): this {
		if (!TOOL_NAME.test(tool.name)) {
			throw new Error(
				`tool name ${JSON.stringify(tool.name)} must match ${TOOL_NAME}`,
			);
		}
		if (this.#tools.has(tool.name)) {
			throw new Error(`tool ${tool.name} is already registered`);
		}
		this.#tools.set(tool.name, tool);
		return this;
	}

	/** Returns the tool with this name, or `undefined` if none is registered (the model made the name up). */
	get(name: string): ConversationTool | undefined {
		return this.#tools.get(name);
	}

	/** Returns the registered tools, in registration order; a run no one watches narrows them (`unattendedTools`). */
	tools(): ConversationTool[] {
		return [...this.#tools.values()];
	}

	/** Returns the tool definitions for the request's `tools`, in registration order. */
	definitions(): Anthropic.Messages.Tool[] {
		return [...this.#tools.values()].map((tool) => ({
			name: tool.name,
			description: tool.description,
			input_schema: tool.inputSchema,
			...(tool.strict ? { strict: true } : {}),
		}));
	}

	/**
	 * Returns the model for the request that sends back the results of `calledTools` (names in the order the
	 * model called them): the first called tool's own model, or {@link defaultModel} if none sets one.
	 *
	 * @throws If a name is not registered.
	 */
	modelAfter(calledTools: readonly string[]): ModelId {
		for (const name of calledTools) {
			const tool = this.#tools.get(name);
			if (tool === undefined) {
				throw new Error(`tool ${name} is not registered`);
			}
			if (tool.model !== undefined) {
				return tool.model;
			}
		}
		return this.defaultModel;
	}
}
