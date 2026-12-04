---

name: env
description: Set up the agent Worker's environment — the chat platforms, the GitHub App, the connected services, the features turned off and the secrets — for local development or the deployed Worker.
---

For local development, run `.agents/skills/env/scripts/local.sh`. With the user, fill in `apps/agent/.env` the keys it prints, which `apps/agent/.env.example` describes, then run `make dev`. For the deployed Worker, set each key with `pnpm --filter @agent/agent exec wrangler secret put <NAME>`; `main` deploys on push. `GET /` on the Worker answers 503 with the unset secrets by name.

Walk the user through only the services whose keys are unset. `<origin>` is the Worker's origin. Teams and Discord are optional: set up only the platforms the user talks on, each with all of its keys. `local.sh` leaves out a platform with none of its keys set.

Slack app

- Event Subscriptions and Interactivity both use `<origin>/webhooks/slack` as the Request URL.
- Bot events: `app_mention`, `message.channels`, and `message.groups` for private channels.
- Bot scopes: `app_mentions:read`, `channels:history`, `channels:read`, `groups:history`, `groups:read`, `chat:write`, `reactions:write`, `users:read`, `files:read`, `files:write` and `search:read.public` (or leave `search:read.public` out and set `DISABLED_TOOLS=slack:chat_search`).
- Guests cannot use the agent; set `SLACK_ALLOW_GUESTS` to `true` only if the user wants them to.
- The workspace's admins and owners are the agent's root admins: they bind channels, register or unregister other people, and appoint in chat (「@bob を管理者にして」) other admins who may do the first two.

Teams bot (`TEAMS_APP_ID` / `TEAMS_APP_PASSWORD` / `TEAMS_APP_TENANT_ID`, optional `TEAMS_SERVICE_URL`)

- A SingleTenant Azure Bot, made with the Teams CLI (`teams app create`) or in the Azure Portal, with the messaging endpoint `<origin>/webhooks/teams`. Made in the Portal, add the Microsoft Teams channel to it.
- `TEAMS_APP_ID` is its Microsoft App ID, `TEAMS_APP_PASSWORD` a client secret of that app and `TEAMS_APP_TENANT_ID` its tenant ID. Without the tenant ID Teams stays off; activities from any other tenant are refused.
- Set `TEAMS_SERVICE_URL` only if the default `https://smba.trafficmanager.net/teams/` does not reach the tenant's Teams.
- The agent cannot ask Teams who its admins are: set `TEAMS_ADMINS` to the Teams user IDs (`29:…`) of its root admins, separated by commas. Unset, only admins appointed in chat may bind channels or register or unregister other people.
- Install the app in each team the agent talks in. Bind each standard channel in `apps/agent/config/channels.json` by its ID, which is the `19:…@thread.tacv2` part of the channel's 「チャンネルへのリンクを取得」 link, URL-decoded: `{ "platform": "teams", "channelId": "19:…@thread.tacv2", "repo": "owner/name" }`. Private and shared channels are refused.
- Files attached in channels cannot be read.

Discord app (`DISCORD_BOT_TOKEN` / `DISCORD_PUBLIC_KEY` / `DISCORD_APPLICATION_ID` / `DISCORD_GUILD_ID`)

- An application with a bot, made in the Discord Developer Portal. On its Bot page, turn on Message Content Intent and reset the token for `DISCORD_BOT_TOKEN`; its General Information page shows `DISCORD_APPLICATION_ID` and `DISCORD_PUBLIC_KEY`.
- Interactions Endpoint URL `<origin>/webhooks/discord`. Save it once the Worker has the Discord secrets.
- Invite the bot to the server from OAuth2's URL Generator with the scope `bot` and the permissions View Channels, Send Messages, Create Public Threads, Send Messages in Threads, Add Reactions and Read Message History.
- With the client's Developer Mode on, 「サーバーIDをコピー」 gives `DISCORD_GUILD_ID` and 「チャンネルIDをコピー」 the ID to bind each channel by in `apps/agent/config/channels.json`: `{ "platform": "discord", "channelId": "<channel ID>", "repo": "owner/name" }`.
- Only members of that guild can use the agent, in DMs too. To narrow it to some roles, set `DISCORD_ALLOWED_ROLES` to their IDs (「ロールIDをコピー」), separated by commas.
- The guild's owner and the members with Administrator or Manage Server are the agent's root admins, as on Slack. To add the members of some roles, set `DISCORD_ADMIN_ROLES` to their IDs, separated by commas.

GitHub App (`omni-stove-agent`, `AGENT_GH_APP_ID` / `AGENT_GH_APP_PRIVATE_KEY`)

- Install it on this repo and on every repo a channel is bound to.
- Repository permissions: Issues, Contents, Pull requests and Actions read and write; Deployments read.
- Webhook URL `<origin>/webhooks/github`, secret `GITHUB_WEBHOOK_SECRET`, events Issues, Issue comment, Pull request, Workflow run and Deployment status.

A repo a channel is bound to also needs the workflows in this repo's `.github/workflows` (`planner.yml`, `issue-worker.yml`, `unblock.yml`, `ci.yml`). `planner.yml` reads the origin from the Actions variable `AGENT_ORIGIN`, `<origin>` without a trailing slash: set it once on the org with `gh variable set AGENT_ORIGIN --org <org> --visibility all --body <origin>` (the token needs `admin:org`; `gh auth refresh -h github.com -s admin:org`), or else on each repo with `gh variable set AGENT_ORIGIN --repo owner/name --body <origin>`.

Notion (`NOTION_TOKEN`)

- An internal integration with the capabilities 「コンテンツを読み取る」 and 「コンテンツを挿入」.
- Each page or database the agent reads or creates under must be shared with it from the page's 「接続」 menu.

Google (`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` / `GOOGLE_TOKEN_KEY`)

- A web application OAuth client with the authorized redirect URI `<origin>/oauth/google/callback`.
- Enable the Drive, Sheets, Slides, Gmail and Calendar APIs.
- The consent screen lists `openid`, `email`, `https://www.googleapis.com/auth/drive.readonly`, `https://www.googleapis.com/auth/spreadsheets.readonly`, `https://www.googleapis.com/auth/drive.file`, `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.freebusy`. A user who linked before `calendar.freebusy` was added links again from the thread to grant it. `gmail.readonly` is a restricted scope: until the app passes Google's verification, add the users as test users.
- `GOOGLE_TOKEN_KEY` is `openssl rand -base64 32`.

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
- To compare a repo's errors before and after a finished request, name its project on the channel's binding in `apps/agent/config/channels.json`: `{ "platform": "slack", "channelId": "C…", "repo": "owner/name", "sentry": { "org": "<org slug>", "project": "<project slug>" } }`. A repo is bound to one project at most.

Preview sign-ins (`PREVIEW_LOGINS`)

- Only for repos whose previews need a sign-in before the screenshots: JSON keyed by `owner/name`, `{"owner/name": {"loginPath": "/login", "fields": {"<CSS selector>": "<value>"}, "submit": "<CSS selector>"}}`. Use a test account. A repo missing from it is shot signed out.

Turning features off (`DISABLED_TOOLS`)

- Only if the user wants some features off. Entries are separated by commas: a group turns off everywhere, `<platform>:<group>` (`slack`, `teams` or `discord`) only on that platform, e.g. `DISABLED_TOOLS="expenses, discord:bookings"`.
- Groups: `documents`, `expenses`, `bookings`, `hotels`, `restaurants`, `web`, `chat_search`, `images`.
