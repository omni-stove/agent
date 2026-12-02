import { dictionary } from "../i18n/locale";

/**
 * The words of the users' registrations (their GitHub links) in each language: the reasons an operation is
 * refused, and the lines `register_user` and `unregister_user` post.
 *
 * @example
 *   userWords(locale).registered(mention(user), user.githubLogin);
 */
export const userWords = dictionary({
	ja: {
		notRegistered:
			"この操作には GitHub との連携が要ります。あなたの GitHub のユーザー名を教えてもらえれば連携します",
		invalidLogin: (login: string) =>
			`${JSON.stringify(login)} は GitHub のユーザー名として正しくありません。英数字とハイフンの39文字以内で指定してください`,
		unknownUserToRegister:
			"登録するユーザーが分かりませんでした。メンションで指定してください",
		notFound: "そのユーザーは登録されていません",
		cannotUnregisterSelf:
			"自分の登録は解除できません。ほかの登録済みの人に頼んでください",
		unknownUserToUnregister:
			"登録を解除するユーザーが分かりませんでした。メンションで指定してください",
		actorUnregisteredMeanwhile:
			"解除する前にあなたの登録が解除されたため、解除しませんでした",
		registered: (who: string, login: string) =>
			`${who} を GitHub の ${login} として登録しました`,
		loginChanged: (who: string, previous: string, login: string) =>
			`${who} の GitHub のログインを ${previous} から ${login} に直しました`,
		unregistered: (who: string, login: string) =>
			`${who}（GitHub の ${login}）の登録を外しました`,
	},
	en: {
		notRegistered:
			"This needs your GitHub account to be linked. Tell me your GitHub username and I will link it.",
		invalidLogin: (login) =>
			`${JSON.stringify(login)} is not a valid GitHub username. Use up to 39 letters, digits and hyphens.`,
		unknownUserToRegister:
			"I could not tell whom to register. Please mention them.",
		notFound: "That user is not registered.",
		cannotUnregisterSelf:
			"You cannot remove your own registration. Please ask another registered person.",
		unknownUserToUnregister:
			"I could not tell whose registration to remove. Please mention them.",
		actorUnregisteredMeanwhile:
			"Your own registration was removed before this one could be, so nothing was removed.",
		registered: (who, login) => `Registered ${who} as ${login} on GitHub.`,
		loginChanged: (who, previous, login) =>
			`Changed ${who}'s GitHub login from ${previous} to ${login}.`,
		unregistered: (who, login) =>
			`Removed the registration of ${who} (${login} on GitHub).`,
	},
});
