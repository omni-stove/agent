import { dictionary } from "../i18n/locale";

/**
 * The words of the users' registrations (their GitHub links) and of the agent's admins in each language: the reasons an operation is
 * refused, and the lines `register_user`, `unregister_user`, `grant_admin` and `revoke_admin` post.
 *
 * @example
 *   userWords(locale).registered(mention(user), user.githubLogin);
 */
export const userWords = dictionary({
	ja: {
		notRegistered:
			"この操作には GitHub との連携が要ります。あなたの GitHub のユーザー名を教えてもらえれば連携します",
		notAdmin:
			"この操作は agent の管理者（Slack ならワークスペースの管理者かオーナー、Discord ならサーバーの管理権限を持つ人と、その人たちが任命した人）だけができます。管理者に頼んでください",
		notRootAdmin:
			"管理者の任命と解任は、Slack ならワークスペースの管理者かオーナー、Discord ならサーバーの管理権限を持つ人だけができます",
		cannotChangeOwnAdmin: "自分自身を任命したり解任したりはできません",
		unknownAdmin:
			"任命または解任する相手が分かりませんでした。メンションで指定してください",
		alreadyRootAdmin:
			"その人はワークスペースやサーバーの管理者なので、任命しなくても agent の管理者です",
		alreadyAdmin: "その人はすでに agent の管理者に任命されています",
		notAppointed:
			"その人は任命された agent の管理者ではありません。ワークスペースやサーバーの管理者は、そちらの権限を外さない限り agent の管理者のままです",
		adminGranted: (who: string) => `${who} を agent の管理者に任命しました`,
		adminRevoked: (who: string) => `${who} を agent の管理者から外しました`,
		invalidLogin: (login: string) =>
			`${JSON.stringify(login)} は GitHub のユーザー名として正しくありません。英数字とハイフンの39文字以内で指定してください`,
		unknownUserToRegister:
			"登録するユーザーが分かりませんでした。メンションで指定してください",
		notFound: "そのユーザーは登録されていません",
		cannotUnregisterSelf:
			"自分の登録は解除できません。ほかの管理者に頼んでください",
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
		notAdmin:
			"Only the agent's admins can do this (on Slack, the workspace's admins and owners; on Discord, those who can manage the server; and those they appointed). Please ask one of them.",
		notRootAdmin:
			"Only the workspace's admins and owners on Slack, or those who can manage the server on Discord, can appoint or dismiss admins.",
		cannotChangeOwnAdmin: "You cannot appoint or dismiss yourself.",
		unknownAdmin:
			"I could not tell whom to appoint or dismiss. Please mention them.",
		alreadyRootAdmin:
			"They are an admin of the workspace or server, so they are already an admin of the agent.",
		alreadyAdmin: "They have already been appointed an admin of the agent.",
		notAppointed:
			"They were not appointed an admin of the agent. Admins of the workspace or server stay admins of the agent until they lose that role there.",
		adminGranted: (who) => `Appointed ${who} an admin of the agent.`,
		adminRevoked: (who) => `Dismissed ${who} as an admin of the agent.`,
		invalidLogin: (login) =>
			`${JSON.stringify(login)} is not a valid GitHub username. Use up to 39 letters, digits and hyphens.`,
		unknownUserToRegister:
			"I could not tell whom to register. Please mention them.",
		notFound: "That user is not registered.",
		cannotUnregisterSelf:
			"You cannot remove your own registration. Please ask another admin.",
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
