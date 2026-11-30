import { describe, expect, it } from "vitest";
import { channelsConfig } from "./config";
import type { Platform } from "./types";

const platforms: readonly string[] = ["slack"] satisfies Platform[];

describe("config/channels.json", () => {
	it("どの紐付けも既知のプラットフォームのチャンネルと owner/name の repo を指す", () => {
		for (const binding of channelsConfig.channels) {
			expect(platforms).toContain(binding.platform);
			expect(binding.channelId).not.toBe("");
			expect(binding.repo).toMatch(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
		}
	});

	it("同じチャンネルを2つの repo に紐付けない", () => {
		const keys = channelsConfig.channels.map(
			(binding) => `${binding.platform}:${binding.channelId}`,
		);
		expect(new Set(keys).size).toBe(keys.length);
	});
});
