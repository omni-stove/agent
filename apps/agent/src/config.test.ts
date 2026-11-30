import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatChannelsConfig } from "./channels/binding";
import { bundledChannelResolver } from "./channels/resolver";
import { channelsConfig } from "./config";

describe("config/channels.json", () => {
	it("どの紐付けも既知のプラットフォームのチャンネルと owner/name の repo を指し、同じチャンネルを2つの repo に紐付けない", () => {
		expect(() => bundledChannelResolver()).not.toThrow();
	});

	it("紐付けの PR が1行の差分になるよう、agent が書き出す形で書かれている", () => {
		const path = join(import.meta.dirname, "../config/channels.json");
		const text = readFileSync(path, "utf8");
		expect(text).toBe(formatChannelsConfig(channelsConfig));
	});
});
