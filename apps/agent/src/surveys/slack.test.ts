import { describe, expect, it } from "vitest";
import type {
	Lookup,
	SlackChannel,
	SlackMembers,
	SlackPeople,
} from "../people/slack";
import { SlackSurveyDirectory } from "./slack";

type ChannelLookup = Lookup<SlackChannel & SlackMembers, SlackChannel>;

function directoryFinding(lookup: ChannelLookup): SlackSurveyDirectory {
	const unused = async (): Promise<never> => {
		throw new Error("not used");
	};
	const people: Pick<
		SlackPeople,
		"findGroup" | "findPerson" | "findChannel" | "profiles"
	> = {
		findGroup: unused,
		findPerson: unused,
		findChannel: async () => lookup,
		profiles: unused,
	};
	return new SlackSurveyDirectory(people);
}

function channel(members: Partial<SlackMembers>): ChannelLookup {
	return {
		status: "found",
		found: {
			channelId: "C1",
			name: "general",
			purpose: null,
			members: ["U1", "U2"],
			excludedMembers: false,
			membersIncomplete: false,
			...members,
		},
	};
}

describe("投稿先のメンバー", () => {
	it("読み切れたメンバーは、そろっているとして返す", async () => {
		const directory = directoryFinding(channel({}));
		await expect(directory.channelMembers("C1")).resolves.toEqual({
			members: ["U1", "U2"],
			complete: true,
		});
	});

	it("メンバーを読み切れていなければ、そろっていないとして返す", async () => {
		const directory = directoryFinding(channel({ membersIncomplete: true }));
		await expect(directory.channelMembers("C1")).resolves.toEqual({
			members: ["U1", "U2"],
			complete: false,
		});
	});

	it("チャンネルの一覧を読み切れずに見つからなければ、公開でないとせず投げる", async () => {
		const directory = directoryFinding({
			status: "not_found",
			near: [],
			truncated: true,
		});
		await expect(directory.channelMembers("C1")).rejects.toThrow();
	});

	it("一覧を読み切って見つからなければ、公開チャンネルではない", async () => {
		const directory = directoryFinding({
			status: "not_found",
			near: [],
			truncated: false,
		});
		await expect(directory.channelMembers("C1")).resolves.toBeNull();
	});
});
