import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardLink,
	CardText,
	Divider,
	Image,
} from "chat";
import type { Locale } from "../i18n/locale";
import { releaseDemoWords } from "./messages";
import type { ReleaseDemoRecord } from "./store";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof CardLink>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>
	| ReturnType<typeof Image>;

/**
 * Every action ID on a demo card starts with this, so the action handler can tell its buttons apart from the other
 * cards' (`proposal:`, `pulls:refix:`, …).
 */
export const RELEASE_DEMO_ACTION_PREFIX = "release_demo:";

/**
 * What a demo card's button asks for, carried in the button's value as JSON: `publish` (「公開する」), `remake`
 * (「作り直す」) or `discard` (「出さない」) the draft `draft`.
 */
export interface ReleaseDemoActionPayload {
	kind: "publish" | "remake" | "discard";
	draft: string;
}

// A release that collects many pull requests would push the buttons out of sight.
const LISTED_PRS = 8;

const SHA_LENGTH = 7;

/**
 * Builds a draft's card: its headline, the poster and the links to the video and the GIF, the scenes (marking those
 * shown as a text card because shooting them failed), the pull requests it shows, the range and the run, then,
 * while it is `drafted`, 「公開する」, 「作り直す」 and 「出さない」, or once answered, who answered it and what follows.
 *
 * Button action IDs start with {@link RELEASE_DEMO_ACTION_PREFIX}; the value is a {@link ReleaseDemoActionPayload}
 * (read it with {@link parseReleaseDemoAction}).
 *
 * @param demo The draft as recorded.
 * @param locale The channel's language, which the card's own words are in.
 * @feature release_demo
 */
export function releaseDemoCard(
	demo: ReleaseDemoRecord,
	locale: Locale,
): CardElement {
	const words = releaseDemoWords(locale);
	const children: CardPart[] = [];
	if (demo.script.headline !== "") {
		children.push(CardText(plain(demo.script.headline)));
	}
	if (demo.urls.poster !== "") {
		children.push(Image({ url: demo.urls.poster, alt: words.posterAlt }));
	}
	if (demo.urls.video !== "") {
		children.push(CardLink({ label: words.videoLink, url: demo.urls.video }));
	}
	if (demo.urls.gif !== "") {
		children.push(CardLink({ label: words.gifLink, url: demo.urls.gif }));
	}
	const fallen = new Set(demo.fallbacks.map((fallback) => fallback.scene));
	if (demo.script.scenes.length > 0) {
		const scenes = demo.script.scenes.map(
			(scene, index) =>
				`${index + 1}. ${plain(scene.title)}${fallen.has(index) ? `（${words.fallbackScene}）` : ""}`,
		);
		children.push(CardText(`${words.scenesHeading}\n${scenes.join("\n")}`));
	}
	if (demo.prs.length > 0) {
		const listed = demo.prs
			.slice(0, LISTED_PRS)
			.map((pr) => `• ${pr.repo}#${pr.number} ${plain(pr.title)}`);
		const more =
			demo.prs.length > LISTED_PRS
				? [words.morePrs(demo.prs.length - LISTED_PRS)]
				: [];
		children.push(CardText([words.prsHeading, ...listed, ...more].join("\n")));
	}
	if (demo.range.base !== "" || demo.range.head !== "") {
		children.push(
			CardText(
				words.range(
					demo.range.base.slice(0, SHA_LENGTH),
					demo.range.head.slice(0, SHA_LENGTH),
				),
			),
		);
	}
	children.push(
		CardLink({ label: words.runLink, url: demo.runUrl }),
		Divider(),
	);
	if (demo.status === "drafted") {
		children.push(
			CardText(words.pending),
			Actions([
				button("publish", words.publishButton, demo.draftId, "primary"),
				button("remake", words.remakeButton, demo.draftId),
				button("discard", words.discardButton, demo.draftId, "danger"),
			]),
		);
	} else {
		children.push(
			CardText(
				words.statuses[demo.status](
					demo.decidedBy === null ? "" : `@${demo.decidedBy}`,
				),
			),
		);
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: words.title(demo.product, demo.version),
		children,
	}) as CardElement;
}

/**
 * Reads the payload of a demo card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a demo card's button or its value is malformed (a card from
 *   an older version, or a forged request).
 */
export function parseReleaseDemoAction(
	actionId: string,
	value: string | undefined,
): ReleaseDemoActionPayload | null {
	if (!actionId.startsWith(RELEASE_DEMO_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { kind, draft } = parsed as Record<string, unknown>;
	if (
		(kind !== "publish" && kind !== "remake" && kind !== "discard") ||
		typeof draft !== "string" ||
		!isDraftId(draft)
	) {
		return null;
	}
	return { kind, draft };
}

/** Tells whether `value` is a draft id as release-demo.yml makes them: 32 lowercase hex digits. */
export function isDraftId(value: string): boolean {
	return /^[0-9a-f]{32}$/.test(value);
}

// Slack reads `<…>` in a card's text as a link or a mention, which the script's and the titles' text is not meant to be.
function plain(text: string): string {
	return text.replaceAll("<", "＜").replaceAll(">", "＞");
}

function button(
	kind: ReleaseDemoActionPayload["kind"],
	label: string,
	draft: string,
	style?: "primary" | "danger",
) {
	const payload: ReleaseDemoActionPayload = { kind, draft };
	return Button({
		id: `${RELEASE_DEMO_ACTION_PREFIX}${kind}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
