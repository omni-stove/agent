import type { Lookup, SlackMembers, SlackPeople } from "../people/slack";
import type {
	SlackNameReader,
	SurveyAudience,
	SurveyAudienceMembers,
	SurveyChannelMembers,
	SurveyGroupLabel,
	SurveyRecipient,
} from "./types";

/** What a question's confirmation card names its recipients with, besides the people's display names. */
export interface SurveyLabels {
	/** Slack usernames by user ID, of the people named one by one. */
	usernames: Map<string, string>;
	/** The user groups' and channels' names and sizes, by their IDs. */
	groups: Map<string, SurveyGroupLabel>;
}

/** Reads the labels of a question's recipients for its confirmation card. */
export interface SurveyLabelReader {
	/**
	 * Returns how `recipients` are named. One that cannot be read is left out, to be shown by its ID.
	 *
	 * @param asked How many of those asked came from each recipient, by its ID, shown as a group's or channel's size.
	 */
	labels(
		recipients: readonly SurveyRecipient[],
		asked: ReadonlyMap<string, number>,
	): Promise<SurveyLabels>;
}

/**
 * Reads from Slack, through {@link SlackPeople}, what a question needs of its recipients: whom each reaches now and who
 * is in its channel (`SurveyAudience`), people's display names (`SlackNameReader`) and the names of its groups and
 * channels for the confirmation card ({@link SurveyLabelReader}). Recipients are looked up by their IDs, so nothing
 * is matched by name here.
 *
 * `members` and `channelMembers` throw when Slack cannot be read, as the desk then refuses to send rather than ask
 * the wrong people; `labels` leaves out what it cannot read.
 */
export class SlackSurveyDirectory
	implements SurveyAudience, SlackNameReader, SurveyLabelReader
{
	readonly #people: Pick<
		SlackPeople,
		"findGroup" | "findPerson" | "findChannel" | "profiles"
	>;

	constructor(
		people: Pick<
			SlackPeople,
			"findGroup" | "findPerson" | "findChannel" | "profiles"
		>,
	) {
		this.#people = people;
	}

	async members(recipient: SurveyRecipient): Promise<SurveyAudienceMembers> {
		switch (recipient.kind) {
			case "usergroup":
				return wholeOf(
					found(await this.#people.findGroup({ name: recipient.id })),
				);
			case "channel":
				return wholeOf(
					found(await this.#people.findChannel({ name: recipient.id })),
				);
			case "user": {
				const person = found(
					await this.#people.findPerson({ name: recipient.id }),
				);
				return person === null
					? { members: [], whole: false }
					: { members: [person.userId], whole: true };
			}
		}
	}

	/**
	 * Returns the members of the public channel `channelId`, `complete` only when Slack's member list was read to the
	 * end, or `null` when it is not a public channel that is not archived.
	 *
	 * @throws {Error} When Slack could not be read, or the channel is not among the channels read while that list was
	 *   cut short, as it may then be among the rest.
	 */
	async channelMembers(
		channelId: string,
	): Promise<SurveyChannelMembers | null> {
		const lookup = await this.#people.findChannel({ name: channelId });
		if (lookup.status === "not_found" && lookup.truncated) {
			throw new Error(
				`the channel ${channelId} is not among the channels read from Slack, whose list was cut short`,
			);
		}
		const channel = found(lookup);
		return channel === null
			? null
			: { members: channel.members, complete: !channel.membersIncomplete };
	}

	async names(userIds: readonly string[]): Promise<Map<string, string>> {
		const profiles = await this.#people.profiles(userIds);
		return new Map(
			[...profiles].map(([userId, profile]) => [userId, profile.name]),
		);
	}

	async labels(
		recipients: readonly SurveyRecipient[],
		asked: ReadonlyMap<string, number>,
	): Promise<SurveyLabels> {
		const usernames = new Map<string, string>();
		const groups = new Map<string, SurveyGroupLabel>();
		const people = recipients
			.filter((recipient) => recipient.kind === "user")
			.map((recipient) => recipient.id);
		const others = recipients.filter((recipient) => recipient.kind !== "user");
		const [profiles, named] = await Promise.all([
			people.length === 0
				? new Map<string, { name: string; username: string }>()
				: this.#people.profiles(people).catch((error: unknown) => {
						console.error("could not read the usernames of a question", error);
						return new Map<string, { name: string; username: string }>();
					}),
			Promise.all(
				others.map(async (recipient) => {
					try {
						return { recipient, name: await this.#nameOf(recipient) };
					} catch (error) {
						console.error(`could not read the name of ${recipient.id}`, error);
						return { recipient, name: null };
					}
				}),
			),
		]);
		for (const [userId, profile] of profiles) {
			usernames.set(userId, profile.username);
		}
		for (const { recipient, name } of named) {
			if (name !== null) {
				groups.set(recipient.id, {
					name,
					members: asked.get(recipient.id) ?? 0,
				});
			}
		}
		return { usernames, groups };
	}

	async #nameOf(recipient: SurveyRecipient): Promise<string | null> {
		if (recipient.kind === "usergroup") {
			return (
				found(await this.#people.findGroup({ name: recipient.id }))?.name ??
				null
			);
		}
		return (
			found(await this.#people.findChannel({ name: recipient.id }))?.name ??
			null
		);
	}
}

/**
 * Returns what a lookup by ID found, or `null` when nothing (or not exactly one) was.
 *
 * @throws {Error} When Slack could not be read.
 */
function found<T>(lookup: Lookup<T, unknown>): T | null {
	if (lookup.status === "unreadable") {
		throw new Error(`Slack could not be read: ${lookup.reason.kind}`);
	}
	return lookup.status === "found" ? lookup.found : null;
}

function wholeOf(members: SlackMembers | null): SurveyAudienceMembers {
	if (members === null) {
		return { members: [], whole: false };
	}
	return {
		members: members.members,
		whole: !members.excludedMembers && !members.membersIncomplete,
	};
}
