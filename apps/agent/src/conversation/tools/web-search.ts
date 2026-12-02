import type Anthropic from "@anthropic-ai/sdk";

/**
 * The Messages API's server tool `web_search`, which the conversation offers to every user, registered or not:
 * the API runs the searches and returns their results in the same response, so the Worker runs nothing.
 *
 * Append it to the request's `tools` after the `ToolRegistry`'s definitions, unless `DISABLED_TOOLS` turns off the
 * `web` group.
 */
export const WEB_SEARCH_TOOL: Anthropic.Messages.WebSearchTool20250305 = {
	// The dynamic-filtering variant (web_search_20260209) does not run on Haiku 5.5, the conversation's model.
	type: "web_search_20250305",
	name: "web_search",
	// Each search is billed on top of the tokens, and it is open to people who have not registered.
	max_uses: 3,
	user_location: {
		type: "approximate",
		country: "JP",
		timezone: "Asia/Tokyo",
	},
};
