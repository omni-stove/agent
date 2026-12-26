---

name: env
description: Set up the agent Worker's environment — the chat platforms, the GitHub App, the connected services and the secrets — for local development or the deployed Worker.
---

For local development, run `.agents/skills/env/scripts/local.sh`. With the user, fill in `apps/agent/.env` the keys it prints, which `apps/agent/.env.example` describes, then run `make dev`. For the deployed Worker, set each key with `pnpm --filter @agent/agent exec wrangler secret put <NAME>`; `main` deploys on push. `GET /` on the Worker answers 503 with the unset secrets by name.

Walk the user through only the services whose keys are unset. `<origin>` is the Worker's origin. Teams and Discord are optional: set up only the platforms the user talks on, each with all of its keys. `local.sh` leaves out a platform with none of its keys set.

Slack app

- Event Subscriptions, Interactivity and every slash command use `<origin>/webhooks/slack` as the Request URL.
- Bot events: `app_mention`, `message.channels`, `message.groups` for private channels, `reaction_added`, by which 🤖 (`robot_face`) on a post in a public channel asks the agent about it, and `team_join` and `member_joined_channel`, by which someone joining the workspace or a channel starts the checklists registered for it (`checklist`).
- Bot scopes: `commands`, `app_mentions:read`, `channels:history`, `channels:read`, `channels:manage` (to create public channels and invite the one asking), `groups:history`, `groups:read`, `chat:write`, `reactions:read`, `reactions:write`, `users:read`, `usergroups:read` (to ask a user group's members with `survey`), `files:read`, `files:write` and `search:read.public` (or leave `search:read.public` out and, once deployed, ask the agent as an admin 「Slack では過去の投稿の検索を止めて」).
- Create a slash command for each name `commandsOn("slack")` returns in `apps/agent/src/chat/commands.ts`, with its `ja` `description` as the Short Description, the Usage Hint left empty and "Escape channels, users, and links sent to your app" on. Then reinstall the app to the workspace.
- Guests cannot use the agent until a root admin asks it 「ゲストも使えるようにして」.
- Mail watches (`mail_watch`) post confidential mail only in one private channel an admin sets (「機密のメールは #mail-private に出して」). Invite the agent to that channel first (`/invite @agent` there): the agent checks that it is private, that it is in it and that it is not shared outside the company, and refuses it otherwise. No scope is added for it. The agent only posts there and answers nothing posted in it, mentions included.
- The workspace's admins and owners are the agent's root admins: they bind channels, register or unregister other people, and appoint in chat (「@bob を管理者にして」) other admins who may do the first two.

Teams bot (`TEAMS_APP_ID` / `TEAMS_APP_PASSWORD` / `TEAMS_APP_TENANT_ID`, optional `TEAMS_SERVICE_URL`)

- A SingleTenant Azure Bot, made with the Teams CLI (`teams app create`) or in the Azure Portal, with the messaging endpoint `<origin>/webhooks/teams`. Made in the Portal, add the Microsoft Teams channel to it.
- `TEAMS_APP_ID` is its Microsoft App ID, `TEAMS_APP_PASSWORD` a client secret of that app and `TEAMS_APP_TENANT_ID` its tenant ID. Without the tenant ID Teams stays off; activities from any other tenant are refused.
- Set `TEAMS_SERVICE_URL` only if the default `https://smba.trafficmanager.net/teams/` does not reach the tenant's Teams.
- The agent cannot ask Teams who its admins are: set `TEAMS_ADMINS` to the Teams user IDs (`29:…`) of its root admins, separated by commas. Unset, only admins appointed in chat may bind channels or register or unregister other people.
- Install the app in each team the agent talks in. Bind each standard channel by asking the agent in it 「このチャンネルは owner/name で」, as one of the agent's admins. Private and shared channels are refused.
- Files attached in channels cannot be read.

Discord app (`DISCORD_BOT_TOKEN` / `DISCORD_PUBLIC_KEY` / `DISCORD_APPLICATION_ID` / `DISCORD_GUILD_ID`)

- An application with a bot, made in the Discord Developer Portal. On its Bot page, turn on Message Content Intent and reset the token for `DISCORD_BOT_TOKEN`; its General Information page shows `DISCORD_APPLICATION_ID` and `DISCORD_PUBLIC_KEY`.
- Interactions Endpoint URL `<origin>/webhooks/discord`. Save it once the Worker has the Discord secrets.
- Invite the bot to the server from OAuth2's URL Generator with the scope `bot` and the permissions View Channels, Send Messages, Create Public Threads, Send Messages in Threads, Add Reactions, Read Message History and Manage Channels (to create public channels).
- With the client's Developer Mode on, 「サーバーIDをコピー」 gives `DISCORD_GUILD_ID`. Bind each channel by asking the agent in it 「このチャンネルは owner/name で」, as one of the agent's admins.
- Only members of that guild can use the agent, in DMs too. To narrow it to some roles, a root admin asks the agent 「@メンバー ロールの人だけ使えるようにして」.
- The guild's owner and the members with Administrator or Manage Server are the agent's root admins, as on Slack. To add the members of some roles, a root admin asks 「@運営 ロールを管理者にして」.
- If the roles allowed to use the agent leave every root admin out, no one can change them back in chat: clear them with `pnpm --filter @agent/agent exec wrangler d1 execute DB --remote --command "DELETE FROM deployment_settings WHERE key = 'discord_allowed_roles'"`.

GitHub App (`omni-stove-agent`, `AGENT_GH_APP_ID` / `AGENT_GH_APP_PRIVATE_KEY`)

- Install it on this repo and on every repo a channel is bound to.
- Repository permissions: Issues, Contents, Pull requests and Actions read and write; Deployments read.
- Webhook URL `<origin>/webhooks/github`, secret `GITHUB_WEBHOOK_SECRET`, events Issues, Issue comment, Pull request, Workflow run and Deployment status.

A repo a channel is bound to also needs the workflows in this repo's `.github/workflows` (`planner.yml`, `issue-worker.yml`, `unblock.yml`, `ci.yml`, and `proposer.yml` for the weekday-morning proposals; a repo without `proposer.yml` gets none). `planner.yml` and `proposer.yml` read the origin from the Actions variable `AGENT_ORIGIN`, `<origin>` without a trailing slash: set it once on the org with `gh variable set AGENT_ORIGIN --org <org> --visibility all --body <origin>` (the token needs `admin:org`; `gh auth refresh -h github.com -s admin:org`), or else on each repo with `gh variable set AGENT_ORIGIN --repo owner/name --body <origin>`.

Notion (`NOTION_TOKEN`)

- An internal integration with the capabilities 「コンテンツを読み取る」 and 「コンテンツを挿入」.
- Each page or database the agent reads or creates under must be shared with it from the page's 「接続」 menu.

Google (`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` / `GOOGLE_TOKEN_KEY`)

- A web application OAuth client with the authorized redirect URI `<origin>/oauth/google/callback`.
- Enable the Drive, Sheets, Slides, Docs, Gmail and Calendar APIs.
- The consent screen lists `openid`, `email`, `https://www.googleapis.com/auth/drive.readonly`, `https://www.googleapis.com/auth/spreadsheets.readonly`, `https://www.googleapis.com/auth/drive.file`, `https://www.googleapis.com/auth/documents`, `https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/gmail.compose`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.freebusy`. A user who linked before `calendar.freebusy`, `gmail.compose`, `documents` or `spreadsheets` was added links again from the thread to grant it. `gmail.readonly` is a restricted scope and `gmail.compose` a sensitive one: until the app passes Google's verification, add the users as test users.
- `GOOGLE_TOKEN_KEY` is `openssl rand -base64 32`.

Outlook (`MICROSOFT_MAIL_CLIENT_ID` / `MICROSOFT_MAIL_CLIENT_SECRET` / `MICROSOFT_TOKEN_KEY`)

- An app registered in the Microsoft Entra admin center (App registrations > New registration) with the supported account types 「任意の組織ディレクトリ内のアカウントと個人用 Microsoft アカウント」 (any organizational directory and personal Microsoft accounts), since users sign in through the `common` authority.
- A Web platform redirect URI `<origin>/oauth/microsoft/callback` (Authentication).
- API permissions: Microsoft Graph delegated `Mail.ReadWrite`, `offline_access` and `User.Read`. A tenant that does not let its users consent to apps needs its admin to grant them; the agent tells the user so with the app's ID.
- `MICROSOFT_MAIL_CLIENT_ID` is its Application (client) ID on the Overview page, and `MICROSOFT_MAIL_CLIENT_SECRET` the value (not the ID) of a client secret made in Certificates & secrets. Note when the secret expires: replace it before then, or every user's Outlook stops until it is.
- `MICROSOFT_TOKEN_KEY` is `openssl rand -base64 32`.

IMAP (`IMAP_TOKEN_KEY` / `IMAP_ALLOWED_HOSTS`)

- For mailboxes such as iCloud or a company's own mail server. Users type the host, the account and an app password in a form the agent's link opens; the password never goes in the thread.
- `IMAP_TOKEN_KEY` is `openssl rand -base64 32`; it encrypts the passwords, so replacing it later makes every IMAP mailbox be registered again. Unset, no IMAP mailbox can be registered.
- `IMAP_ALLOWED_HOSTS` is the IMAP hosts a mailbox may be on, separated by commas (e.g. `imap.mail.me.com,imap.example.co.jp`). Ask the user which; empty allows any public host.

freee (`FREEE_OAUTH_CLIENT_ID` / `FREEE_OAUTH_CLIENT_SECRET` / `FREEE_TOKEN_KEY`)

- An app made in the freee app store's developer console (アプリ管理), with the callback URL `<origin>/oauth/freee/callback`.
- Permissions: 経費申請 and ファイルボックス (証憑) read and write; ユーザー情報 and 事業所 read.
- The company needs a freee 会計 plan with 経費精算 (法人ベーシック and above, or 個人事業主プレミアム).
- `FREEE_TOKEN_KEY` is `openssl rand -base64 32`.

Rakuten (`RAKUTEN_APPLICATION_ID` / `RAKUTEN_ACCESS_KEY`)

- An app registered on Rakuten Developers (https://webservice.rakuten.co.jp/), whose アプリ情報 shows both keys.
- If the app lists allowed websites, add `<origin>`.

Hot Pepper (`HOTPEPPER_API_KEY`)

- Sign up for ホットペッパーグルメ Webサービス (https://webservice.recruit.co.jp/) with an email address; the API key comes by mail.

Image generation (`IMAGE_MODELS`, with `OPENAI_API_KEY` / `GEMINI_API_KEY` / `FAL_KEY` / `MODELSLAB_API_KEY`)

- Ask the user which provider (`openai`, `gemini`, `fal`, `modelslab`) and model draws each image use (`character`, `background`, `item`, `general`), and set the keys of the providers chosen.
- `IMAGE_MODELS` is `<use>=<provider>:<model>` separated by commas, with `default` for the uses not named. `<use>+ref` (or `default+ref`) sets the model used with reference images, which is otherwise the use's own. A fal text-to-image model such as `fal-ai/flux/dev` takes none: set `+ref` to an editing model such as `fal-ai/flux-2/edit`. On ModelsLab, only `flux-kontext-dev` and `qwen-edit-*` take references other than to edit or to follow the composition.
- OpenAI: an API key from platform.openai.com. Gemini: an API key from Google AI Studio. fal.ai: a key from the fal dashboard, and ask fal to let the account turn its safety checker off. ModelsLab: the API key from its dashboard.

Figma (`FIGMA_TOKEN`)

- A personal access token (Figma の Settings → Security → Personal access tokens) with the scope `file_content:read`. Its owner must be able to open each file whose links are read.

Sentry (`SENTRY_TOKEN`)

- An auth token (an internal integration's, or a personal one) with the scopes `event:read`, `project:read` and `org:read`.
- To compare a repo's errors before and after a finished request, name its project on the channel's binding in D1: `pnpm --filter @agent/agent exec wrangler d1 execute DB --remote --command "UPDATE channel_bindings SET sentry_org = '<org slug>', sentry_project = '<project slug>' WHERE repo = 'owner/name'"`. A repo is bound to one project at most. Rebinding the channel to another repo clears it.

Preview sign-ins (`PREVIEW_LOGIN_KEY`)

- Only for repos whose previews need a sign-in before the screenshots. Set `PREVIEW_LOGIN_KEY` to `openssl rand -base64 32`; replacing it later makes every sign-in be set again.
- Then an admin of the agent asks it in Slack or Discord 「プレビューは /login で #email と #password に入れて、button[type=submit] で送信」, and types the values (use a test account) in the form the card's button opens; they never go in the thread. A repo without one is shot signed out.

X search (`XAI_API_KEY` / `XAI_MODEL`)

- Optional. With both set, `web_search` and the background research can look up posts on X; with either unset, they search the web alone.
- `XAI_API_KEY` is an API key from the xAI console (https://console.x.ai/) of a team with credits. `XAI_MODEL` is a model that takes the `x_search` tool, such as `grok-4-1-fast`; ask the user which.
- Each search is billed by xAI on top of the tokens, and `web_search` is open to people who have not linked GitHub.

Internal pages (`PAGES_ORIGIN`, and the `apps/pages` Worker)

- Optional. `web_page` makes single HTML pages from a thread and puts them in the `SNAPSHOTS` bucket, which the `apps/pages` Worker serves behind Cloudflare Access. Without `PAGES_ORIGIN` the agent does not offer it.
- In Cloudflare Zero Trust, create a self-hosted Access application for the pages Worker's hostname, with a policy that lets in only the company's people (e.g. their email domain or identity provider group). Note the team domain (`<team>.cloudflareaccess.com`) and the application's Audience (AUD) tag.
- Set them on the pages Worker and deploy it; it refuses every request while either is unset:
  `pnpm --filter @agent/pages exec wrangler secret put ACCESS_TEAM_DOMAIN`, `pnpm --filter @agent/pages exec wrangler secret put ACCESS_AUD`, then `make deploy-pages`.
- Set `PAGES_ORIGIN` on the agent to the pages Worker's origin (`https://host`, no path); anything that is not `https` (or `http://localhost` for `make dev`) is ignored and logged.
- Locally, run `make dev-pages ARGS="--var ACCESS_DEV_BYPASS:true"` beside `make dev` and set `PAGES_ORIGIN` in `apps/agent/.env` to its `http://localhost:<port>`.

Creating channels

- Not a secret: `create_channel` uses the Slack scope `channels:manage` and the Discord permission Manage Channels above. A Slack app installed before `channels:manage` was added must be reinstalled to grant it. On Discord it also needs `DISCORD_GUILD_ID`; without it, and on Teams, the agent does not offer it.

Turning features off

- Not a secret: the agent's admins turn groups of tools off or on in chat, everywhere, on one platform or in one channel (「このチャンネルでは画像を止めて」), and 「設定を見せて」 shows them. They are kept in D1 (`deployment_settings` and `channel_tool_settings`).
- `notes` stops the channel's notes (`channel_note`) and keeps them from being shown to the model, `channels` stops `create_channel`, and `pages` stops `web_page`. `web` stops the X search and the background research along with `web_search`.
