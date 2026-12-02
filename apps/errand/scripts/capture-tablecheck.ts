/**
 * Saves a real TableCheck booking page as a fixture for `src/sites/tablecheck.fixture.test.ts`:
 * `make capture-tablecheck ARGS="<state> <shop slug> <date> <HH:MM>"`, e.g.
 * `make capture-tablecheck ARGS="open taipei-gyoza-choki-nishiogikubo 2026-12-10 19:00"` (in ARGS because make
 * takes a goal with a colon for a rule).
 *
 * It opens the shop's English booking page (the one the adapter drives) for 2 people on `<date>` in the local
 * Chrome, chooses `<HH:MM>`, waits until the page has said whether the time is open, and writes the page as it
 * then stands to `src/sites/fixtures/tablecheck/<state>-<today>.html`, removing that state's older fixtures.
 * The state `invalid` also presses 確定画面へ with every guest field empty, which the site refuses without
 * booking anything. Scripts and the CSRF token are left out of the saved page.
 *
 * The states the fixture test reads, and a page that showed each when the fixtures were last saved:
 * - `open`: the time is open (taipei-gyoza-choki-nishiogikubo)
 * - `course`: the shop wants a course chosen first (168tenshin-ginzainz)
 * - `category`: the shop wants a seat category chosen first (adacchio)
 * - `other-day`: the day is full and other days are offered (acanto, on a busy day)
 * - `unavailable`: the time is full (60c1d8ee24dfd6001eb91e4c-1, on a busy day)
 * - `invalid`: the site's message for missing guest details (any shop with an open time)
 *
 * Needs Google Chrome installed. Exits non-zero when the arguments are wrong or the page does not answer.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const STATES = [
	"open",
	"course",
	"category",
	"other-day",
	"unavailable",
	"invalid",
] as const;
const DIR = join(import.meta.dirname, "../src/sites/fixtures/tablecheck");
const SETTLED =
	"#availability.tam-success, #availability.tam-warning, #availability.tam-danger";

const [state, slug, date, time] = process.argv.slice(2);
if (
	!STATES.includes(state as (typeof STATES)[number]) ||
	slug === undefined ||
	!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ||
	!/^\d{2}:\d{2}$/.test(time ?? "")
) {
	console.error(
		`usage: capture-tablecheck <${STATES.join("|")}> <shop slug> <YYYY-MM-DD> <HH:MM>`,
	);
	process.exit(1);
}

/** "19:00" as the English page labels it: "7:00 PM". */
function englishLabel(hhmm: string): string {
	const [hours = 0, minutes = 0] = hhmm.split(":").map(Number);
	const suffix = hours < 12 ? "AM" : "PM";
	return `${hours % 12 === 0 ? 12 : hours % 12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

/** Drops what changes on every load or should not be committed, keeping every element the selectors look at. */
function sanitize(html: string): string {
	return html
		.replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/g, "$1$2")
		.replace(/<ul class="iti__country-list[^"]*"[\s\S]*?<\/ul>/g, "")
		.replace(/(<meta name="csrf-token" content=")[^"]*/g, "$1REDACTED")
		.replace(/(name="authenticity_token" value=")[^"]*/g, "$1REDACTED")
		.replace(/(authenticity_token=)[\w%-]+/g, "$1REDACTED");
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage({ locale: "en-US" });
	const url = `https://www.tablecheck.com/en/shops/${slug}/reserve?num_people=2&start_date=${date}`;
	await page.goto(url, { waitUntil: "networkidle" });
	const select = page.locator('select[name="reservation[start_at_epoch]"]');
	const label = englishLabel(time as string);
	const option = select
		.locator("option")
		.filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
	const value =
		(await option.count()) === 1 ? await option.getAttribute("value") : null;
	if (value === null) {
		throw new Error(`${url} has no time ${label}`);
	}
	await select.selectOption(value);
	await page.locator(SETTLED).waitFor({ timeout: 20_000 });
	// A full day first shows 「Checking other dates…」, then offers other days in its place.
	await page
		.locator("#availability")
		.filter({ hasNotText: "Checking other dates" })
		.waitFor({ timeout: 20_000 });
	if (state === "invalid") {
		await page
			.locator(
				'form#new_reservation .reservation-only input[type="submit"][name="commit"]',
			)
			.click();
		await page.locator(".alert-danger").first().waitFor({ timeout: 20_000 });
	}
	mkdirSync(DIR, { recursive: true });
	for (const old of readdirSync(DIR)) {
		if (old.startsWith(`${state}-`)) {
			rmSync(join(DIR, old));
		}
	}
	const today = new Date().toISOString().slice(0, 10);
	const file = join(DIR, `${state}-${today}.html`);
	writeFileSync(file, sanitize(await page.content()));
	console.log(file);
} finally {
	await browser.close();
}
