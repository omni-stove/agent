/** A person of the cases' Slack workspace. */
export interface CaseSlackPerson {
	userId: string;
	username: string;
	/** The display name, which is also the full name. */
	name: string;
	title?: string;
}

/** A user group of the cases' Slack workspace. */
export interface CaseSlackGroup {
	groupId: string;
	name: string;
	handle: string;
	description: string;
	/** The members' usernames. */
	members: string[];
}

/** A public channel of the cases' Slack workspace, which everyone is in. */
export interface CaseSlackChannel {
	channelId: string;
	name: string;
}

/** The ID of the cases' Slack workspace. */
export const CASE_SLACK_TEAM = "T0EVAL";

/**
 * The people of the cases' Slack workspace, which `survey` looks names up in: alice and bob are the users of the
 * cases, and two people are called 佐藤, so that a case asking 佐藤さん has to ask which one is meant.
 */
export const CASE_SLACK_PEOPLE: readonly CaseSlackPerson[] = [
	{ userId: "U0ALICE", username: "alice", name: "Alice Arita" },
	{ userId: "U0BOB", username: "bob", name: "Bob Baba" },
	{
		userId: "U0CAROL01",
		username: "carol",
		name: "Carol Chiba",
		title: "デザイナー",
	},
	{
		userId: "U0DAVE001",
		username: "dave",
		name: "Dave Doi",
		title: "デザイナー",
	},
	{
		userId: "U0SATO001",
		username: "sato.ichiro",
		name: "佐藤 一郎",
		title: "エンジニア",
	},
	{
		userId: "U0SATO002",
		username: "sato.hanako",
		name: "佐藤 花子",
		title: "営業",
	},
	{
		userId: "U0SUZUKI1",
		username: "suzuki",
		name: "鈴木 健",
		title: "エンジニア",
	},
];

/** The user groups of the cases' Slack workspace. */
export const CASE_SLACK_GROUPS: readonly CaseSlackGroup[] = [
	{
		groupId: "S0DESIGN1",
		name: "デザインチーム",
		handle: "design",
		description: "プロダクトのデザイン",
		members: ["bob", "carol", "dave"],
	},
	{
		groupId: "S0DEVTEAM",
		name: "開発チーム",
		handle: "dev",
		description: "プロダクトの開発",
		members: ["alice", "bob", "sato.ichiro", "suzuki"],
	},
];

/** The public channels of the cases' Slack workspace; `dev` is the cases' thread's channel. */
export const CASE_SLACK_CHANNELS: readonly CaseSlackChannel[] = [
	{ channelId: "C0DEV", name: "dev" },
	{ channelId: "C0INFRA", name: "infra" },
	{ channelId: "C0GENERAL", name: "general" },
	{ channelId: "C0SALES", name: "sales" },
];

/** Returns the public channel of the cases' workspace named `name` (without `#`). */
export function caseSlackChannel(name: string): CaseSlackChannel | undefined {
	return CASE_SLACK_CHANNELS.find((each) => each.name === name);
}

/** A group or a person of the cases' workspace, with the user IDs it reaches. */
export interface CaseSlackRecipient {
	kind: "usergroup" | "user";
	id: string;
	members: string[];
}

/**
 * Finds a group by its handle or a person by their username, as a case names whom its surveys ask.
 *
 * @returns `null` if the workspace has neither.
 */
export function caseSlackRecipient(name: string): CaseSlackRecipient | null {
	const group = CASE_SLACK_GROUPS.find((each) => each.handle === name);
	if (group !== undefined) {
		return {
			kind: "usergroup",
			id: group.groupId,
			members: group.members.flatMap((username) => {
				const person = caseSlackPerson(username);
				return person === undefined ? [] : [person.userId];
			}),
		};
	}
	const person = caseSlackPerson(name);
	return person === undefined
		? null
		: { kind: "user", id: person.userId, members: [person.userId] };
}

/** Returns the person of the cases' workspace whose username is `username`. */
export function caseSlackPerson(username: string): CaseSlackPerson | undefined {
	return CASE_SLACK_PEOPLE.find((each) => each.username === username);
}

/**
 * Slack's Web API over the cases' workspace, as `SlackPeople` calls it: `users.list`, `usergroups.list`,
 * `conversations.list` and `conversations.members` (everyone is in every channel).
 *
 * @throws From the returned fetch, for any other method, so that a case does not reach Slack.
 */
export function caseSlackApi(): typeof fetch {
	const userIds = CASE_SLACK_PEOPLE.map((person) => person.userId);
	const bodies: Record<string, unknown> = {
		"users.list": {
			ok: true,
			members: CASE_SLACK_PEOPLE.map((person) => ({
				id: person.userId,
				name: person.username,
				team_id: CASE_SLACK_TEAM,
				real_name: person.name,
				profile: {
					display_name: person.name,
					real_name: person.name,
					...(person.title === undefined ? {} : { title: person.title }),
				},
			})),
		},
		"usergroups.list": {
			ok: true,
			usergroups: CASE_SLACK_GROUPS.map((group) => ({
				id: group.groupId,
				name: group.name,
				handle: group.handle,
				description: group.description,
				users: caseSlackRecipient(group.handle)?.members ?? [],
			})),
		},
		"conversations.list": {
			ok: true,
			channels: CASE_SLACK_CHANNELS.map((channel) => ({
				id: channel.channelId,
				name: channel.name,
				is_private: false,
				is_archived: false,
			})),
		},
		"conversations.members": { ok: true, members: userIds },
	};
	return async (input) => {
		const method = new URL(String(input)).pathname.split("/").at(-1) ?? "";
		const body = bodies[method];
		if (body === undefined) {
			throw new Error(`the cases' Slack does not answer ${method}`);
		}
		return Response.json(body);
	};
}
