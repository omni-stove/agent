import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import type { ResearchSource } from "./search";

/** The most questions one background research request may have. */
export const MAX_RESEARCH_QUESTIONS = 10;

/** One question of a background research request, as the conversation model hands it over. */
export interface ResearchQuestionInput {
	question: string;
	/** `web` when left out. */
	source?: ResearchSource;
}

/**
 * What {@link ResearchStarter.start} did: `accepted`, with `reply` listing the questions being researched; or
 * `refused` with the reason to tell, `final` unless the model can fix the input.
 */
export type ResearchStartOutcome =
	| { kind: "accepted"; requestId: number; reply: string }
	| { kind: "refused"; reason: string; final: boolean };

/** Takes background research for `web_search`'s `research`; `BackgroundResearch` or a fake in tests. */
export interface ResearchStarter {
	/** Where questions may be looked up: always `web`, and `x` when X search is set up. */
	readonly sources: readonly ResearchSource[];
	/**
	 * Takes the questions of `input` to research in the background, as the model sent them (unchecked).
	 *
	 * @param locale The thread's language, which the reply and the refusals are written in.
	 */
	start(
		input: { user: ChatUser; topic: unknown; questions: unknown },
		locale: Locale,
	): Promise<ResearchStartOutcome>;
}
