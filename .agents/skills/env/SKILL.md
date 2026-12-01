---

name: env
description: Set up the agent Worker's environment — the Slack app, the GitHub App, Notion, Google OAuth, the freee app, the Rakuten app, the Hot Pepper API key, Figma, Sentry, preview sign-ins and the secrets — for local development or the deployed Worker.
---

For local development, run `.agents/skills/env/scripts/local.sh`. It prints the keys of `apps/agent/.env` still unset; `apps/agent/.env.example` says what each one is. Fill them with the user, then `make dev`. For the deployed Worker, set each key with `pnpm --filter @agent/agent exec wrangler secret put <NAME>`; `main` deploys on push. `GET /` on the Worker answers 503 with the unset secrets by name.

Walk the user through only the services whose keys are unset. `<origin>` is the Worker's origin.

Slack app

- Event Subscriptions and Interactivity both use `<origin>/webhooks/slack` as the Request URL.
- Bot events: `app_mention`, `message.channels`, and `message.groups` for private channels.
- Bot scopes: `app_mentions:read`, `channels:history`, `channels:read`, `groups:history`, `groups:read`, `chat:write`, `reactions:write`, `users:read` and `files:read`.

GitHub App (`omni-stove-agent`, `AGENT_GH_APP_ID` / `AGENT_GH_APP_PRIVATE_KEY`)

- Install it on this repo and on every repo a channel is bound to.
- Repository permissions: Issues, Contents, Pull requests and Actions read and write; Deployments read.
- Webhook URL `<origin>/webhooks/github`, secret `GITHUB_WEBHOOK_SECRET`, events Issues, Issue comment, Pull request, Workflow run and Deployment status.

A repo a channel is bound to also needs the workflows in this repo's `.github/workflows` (`planner.yml`, `issue-worker.yml`, `unblock.yml`, `ci.yml`). `planner.yml` passes `<origin>/api` as `agent-api-url` and `<origin>/webhooks/planner` as `webhook-url`; the callers' post-json action posts to `<origin>/webhooks/results`.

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
- If the app lists allowed websites, add `<origin>`: the agent sends `<origin>/` as `Referer` when it knows the origin.

Hot Pepper (`HOTPEPPER_API_KEY`)

- Sign up for ホットペッパーグルメ Webサービス (https://webservice.recruit.co.jp/) with an email address; the API key comes by mail.

Figma (`FIGMA_TOKEN`)

- A personal access token (Figma の Settings → Security → Personal access tokens) with the scope `file_content:read`. Its owner must be able to open each file whose links are read.

Sentry (`SENTRY_TOKEN`)

- An auth token (an internal integration's, or a personal one) with the scopes `event:read`, `project:read` and `org:read`.
- To compare a repo's errors before and after a finished request, name its project on the channel's binding in `apps/agent/config/channels.json`: `{ "platform": "slack", "channelId": "C…", "repo": "owner/name", "sentry": { "org": "<org slug>", "project": "<project slug>" } }`. A repo is bound to one project at most.

Preview sign-ins (`PREVIEW_LOGINS`)

- Only for repos whose previews need a sign-in before the screenshots: JSON keyed by `owner/name`, `{"owner/name": {"loginPath": "/login", "fields": {"<CSS selector>": "<value>"}, "submit": "<CSS selector>"}}`. Use a test account. A repo missing from it is shot signed out.
