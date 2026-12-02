import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { localParts } from "../local-parts";
import { SELECTORS, slotsFromOptions, type TimeOption } from "./tablecheck";

const DIR = join(import.meta.dirname, "fixtures/tablecheck");
const STATES = [
	"open",
	"course",
	"category",
	"other-day",
	"unavailable",
	"invalid",
] as const;
type State = (typeof STATES)[number];

/** The availability each fixture was saved in, as a key of `SELECTORS.availability`. */
const AVAILABILITY: Record<
	Exclude<State, "invalid">,
	keyof typeof SELECTORS.availability
> = {
	open: "open",
	course: "choice",
	category: "choice",
	"other-day": "full",
	unavailable: "full",
};

type Doc = ReturnType<
	InstanceType<typeof Window>["DOMParser"]["prototype"]["parseFromString"]
>;
type El = NonNullable<ReturnType<Doc["querySelector"]>>;

/** Parses the one fixture saved for `state` by `make capture-tablecheck`. */
function fixture(state: State): Doc {
	const files = readdirSync(DIR).filter(
		(file) => file.startsWith(`${state}-`) && file.endsWith(".html"),
	);
	expect(files, `one fixture for ${state}`).toHaveLength(1);
	const html = readFileSync(join(DIR, files[0] as string), "utf8");
	const window = new Window();
	return new window.DOMParser().parseFromString(html, "text/html");
}

/**
 * Whether `element` shows, as far as markup tells without the site's CSS: it is not a hidden input, and nothing
 * around it is hidden with Bootstrap's `hide`/`hidden` classes, an unopened modal, the `hidden` attribute or an
 * inline `display: none`.
 */
function shown(element: El): boolean {
	for (let at: El | null = element; at !== null; at = at.parentElement) {
		const classes = at.classList;
		if (
			classes.contains("hide") ||
			classes.contains("hidden") ||
			(classes.contains("modal") && !classes.contains("in")) ||
			at.hasAttribute("hidden") ||
			at.getAttribute("type") === "hidden" ||
			/display:\s*none/.test(at.getAttribute("style") ?? "")
		) {
			return false;
		}
	}
	return true;
}

function shownAll(doc: Doc, selector: string): El[] {
	return [...doc.querySelectorAll(selector)].filter(shown);
}

function timeOptions(doc: Doc): TimeOption[] {
	return [...doc.querySelectorAll(SELECTORS.reserve.timeOptions)].map(
		(option) => ({
			value: option.getAttribute("value"),
			label: option.textContent ?? "",
			disabled: option.hasAttribute("disabled"),
		}),
	);
}

describe.each(STATES)("the real booking page (%s)", (state) => {
	const doc = fixture(state);

	it("has one of each field the adapter fills, and the button to the confirmation page", () => {
		const { reserve, guest } = SELECTORS;
		for (const selector of [
			reserve.partySize,
			reserve.date,
			reserve.time,
			guest.lastName,
			guest.firstName,
			guest.phone,
			guest.email,
			guest.requests,
			guest.toConfirm,
		]) {
			expect(shownAll(doc, selector), selector).toHaveLength(1);
		}
		expect(doc.querySelector(reserve.date)?.getAttribute("value")).toMatch(
			/^\d{4}-\d{2}-\d{2}$/,
		);
		expect(
			doc.querySelectorAll(`${reserve.partySize} option[value="2"]`),
		).toHaveLength(1);
	});

	it("shows none of the signs that hand off", () => {
		for (const [reason, selector] of Object.entries(SELECTORS.blockers)) {
			expect(shownAll(doc, selector), reason).toEqual([]);
		}
	});

	it("lists times the adapter reads as the shop's local times", () => {
		const options = timeOptions(doc);
		const date = doc
			.querySelector(SELECTORS.reserve.date)
			?.getAttribute("value");
		const slots = slotsFromOptions(options, "shop", 2, "searchSlots");

		expect(slots.length).toBeGreaterThan(0);
		expect(slots).toHaveLength(options.filter((option) => option.value).length);
		const nextDay = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
			.toISOString()
			.slice(0, 10);
		for (const slot of slots) {
			expect(slot.startsAt).toMatch(/\+09:00$/);
			// A shop open past midnight lists those times under the day it opened.
			expect([date, nextDay]).toContain(localParts(slot.startsAt)?.date);
		}
	});

	if (state === "invalid") {
		it("shows the site's message for the missing details", () => {
			const errors = shownAll(doc, SELECTORS.guest.error);
			expect(errors).toHaveLength(1);
			expect(errors[0]?.textContent).toContain("can't be blank");
		});
	} else {
		const expected = AVAILABILITY[state];

		it(`shows the time as ${expected} and no other answer`, () => {
			for (const [key, selector] of Object.entries(SELECTORS.availability)) {
				expect(shownAll(doc, selector).length > 0, key).toBe(key === expected);
			}
		});

		it("shows no error before the guest's details are sent", () => {
			expect(shownAll(doc, SELECTORS.guest.error)).toEqual([]);
		});
	}
});

describe("the real booking page (open)", () => {
	it("reads 7:00 PM as 19:00 on the chosen day", () => {
		const doc = fixture("open");
		const date = doc
			.querySelector(SELECTORS.reserve.date)
			?.getAttribute("value");
		const option = timeOptions(doc).find(
			(candidate) => candidate.label.trim() === "7:00 PM",
		);

		expect(option).toBeDefined();
		const [slot] = slotsFromOptions(
			[option as TimeOption],
			"shop",
			2,
			"searchSlots",
		);
		expect(slot?.startsAt).toBe(`${date}T19:00:00+09:00`);
	});
});
