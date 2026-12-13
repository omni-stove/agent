/** One stretch of a transcript spoken by one speaker. */
export interface TranscriptCue {
	/** The speaker's name from the cue's `<v>` tag, or `null` when the cue names none. */
	speaker: string | null;
	/** What was said, with tags removed and entities decoded, on one line. */
	text: string;
	/** When it was said, in milliseconds from the start of the transcript, or `null` when the text has no timings. */
	startMs: number | null;
}

const TIMESTAMP = /^(?:(\d+):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
const VOICE_TAG = /<v(?:\.[^\s>]*)?(?:[ \t]+([^>]*))?>/g;
const ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	lrm: "",
	rlm: "",
};

/**
 * Reads a WebVTT transcript, as Graph returns a Teams meeting's (`text/vtt`), into its cues in order, then joins
 * the cues that follow one another with the same speaker into one (see {@link mergeSpeakerRuns}).
 *
 * A cue with several `<v>` spans gives one cue per span, all at the cue's start; text before the first span has no
 * speaker. `NOTE`, `STYLE` and `REGION` blocks, cue identifiers and settings, and empty cues are left out. Text
 * with no cue timings at all (as a transcript read without speaker names may be) is returned as one cue without a
 * speaker or a time.
 *
 * @example
 *   parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Alice>Hello</v>");
 *   // [{ speaker: "Alice", text: "Hello", startMs: 1000 }]
 */
export function parseVtt(vtt: string): TranscriptCue[] {
	const normalized = vtt.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
	if (!normalized.includes("-->")) {
		const text = cleanText(normalized.replace(/^WEBVTT[^\n]*/, ""));
		return text === "" ? [] : [{ speaker: null, text, startMs: null }];
	}
	const cues: TranscriptCue[] = [];
	for (const block of normalized.split(/\n[ \t]*\n/)) {
		const lines = block.split("\n").filter((line) => line.trim() !== "");
		if (lines.length === 0 || /^(?:NOTE|STYLE|REGION)\b/.test(lines[0])) {
			continue;
		}
		const timing = lines.findIndex((line) => line.includes("-->"));
		if (timing === -1) {
			continue;
		}
		const startMs = parseTimestamp(lines[timing].split("-->")[0].trim());
		if (startMs === null) {
			continue;
		}
		const payload = lines.slice(timing + 1).join("\n");
		for (const { speaker, text } of voiceSpans(payload)) {
			cues.push({ speaker, text, startMs });
		}
	}
	return mergeSpeakerRuns(cues);
}

/**
 * Joins each run of cues that follow one another with the same speaker (cues without a speaker are never merged,
 * as they may be different people) into one cue at the run's first start, its texts separated by a space.
 *
 * @returns New cues; `cues` is not changed.
 */
export function mergeSpeakerRuns(
	cues: readonly TranscriptCue[],
): TranscriptCue[] {
	const merged: TranscriptCue[] = [];
	for (const cue of cues) {
		const last = merged.at(-1);
		if (
			last !== undefined &&
			last.speaker !== null &&
			last.speaker === cue.speaker
		) {
			last.text = `${last.text} ${cue.text}`;
		} else {
			merged.push({ ...cue });
		}
	}
	return merged;
}

/** Splits a cue's payload at its `<v>` tags into the speaker and cleaned text of each span, leaving out empty ones. */
function voiceSpans(
	payload: string,
): { speaker: string | null; text: string }[] {
	const tags = [...payload.matchAll(VOICE_TAG)];
	const spans: { speaker: string | null; raw: string }[] = [];
	spans.push({ speaker: null, raw: payload.slice(0, tags[0]?.index) });
	tags.forEach((tag, i) => {
		const start = (tag.index ?? 0) + tag[0].length;
		const end = tags[i + 1]?.index ?? payload.length;
		const speaker = cleanText(tag[1] ?? "");
		spans.push({
			speaker: speaker === "" ? null : speaker,
			raw: payload.slice(start, end),
		});
	});
	return spans.flatMap(({ speaker, raw }) => {
		const text = cleanText(raw);
		return text === "" ? [] : [{ speaker, text }];
	});
}

function cleanText(raw: string): string {
	return decodeEntities(raw.replace(/<[^>]*>/g, ""))
		.replace(/\s+/g, " ")
		.trim();
}

function decodeEntities(text: string): string {
	return text.replace(
		/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi,
		(entity, hex: string | undefined, decimal: string | undefined, name) => {
			if (hex !== undefined || decimal !== undefined) {
				const code = Number.parseInt(hex ?? decimal ?? "", hex ? 16 : 10);
				return code > 0 && code <= 0x10ffff
					? String.fromCodePoint(code)
					: entity;
			}
			const key = String(name).toLowerCase();
			return Object.hasOwn(ENTITIES, key) ? ENTITIES[key] : entity;
		},
	);
}

/** Reads a WebVTT timestamp (`hh:mm:ss.ttt` or `mm:ss.ttt`) as milliseconds, or returns `null` for anything else. */
function parseTimestamp(value: string): number | null {
	const match = TIMESTAMP.exec(value);
	if (match === null) {
		return null;
	}
	const [, hours, minutes, seconds, millis] = match;
	return (
		((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) *
			1000 +
		Number(millis)
	);
}
