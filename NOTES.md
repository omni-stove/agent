# agent 設計メモ

チャット（最初は Slack）のスレッドを窓口に、依頼の計画 → 未決の点の確認 → GitHub Issue への起票 → 実装の見守りまでを
会話の形で束ねる agent。slack-pipeline を置き換える。

## 前提: 既存の仕組み

| repo                        | 役割                                                                                                                                                                                                                                            | この agent との関係                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `omni-stove/.github`        | `issue-worker.yml`（ラベル `bug` / `implementation` / `prototype` / `security` で起動し、エージェントが編集して PR にする）、CI Gate（レビュー・自動修正・自動マージ）、`unblock.yml`（blocked by が閉じたら待っていた Issue にラベルを付ける） | **実行エンジン。そのまま使う**                                                                         |
| `omni-stove/skill-kit`      | `shared/skills/delegate`: 手元でタスクを分割し、親 + 子 Issue（依存は blocked by、最後に `manual`）を起票する                                                                                                                                   | **分割のロジックを planner に流用する**（`create.sh` / `parent.sh` / `report.sh` / `similar.sh`）      |
| `omni-stove/slack-pipeline` | Slack → Issue 起票、GitHub / CI → Slack 通知（Cloudflare Workers + D1 + KV + Queues）                                                                                                                                                           | **置き換え対象。** 流用候補: Slack の署名検証、スレッド URL の要約、Notion 連携、GitHub webhook の処理 |

方針: **会話の主導権は LLM、実行はラベルと決まった手順の step。**
LLM が決めるのは「どの tool を、いつ呼ぶか」だけ。ブランチや PR の整形は `.github` の step が持つ。

## 流れ

```
依頼 + 判断材料（Slack スレッド / Google / Notion の URL）
   ▼
判断材料を依頼者の権限で取得し、原文をそのまま保存（スナップショット）
   ▼
親 Issue を作り、`planning` ラベルを付ける
   ▼
planner（Actions）がコードと判断材料の原文を読み、分割案と未決の点（選択肢 + 推奨案）を親 Issue にコメントし、agent に返す
   ├─ 未決の点なし ───────────────────────────────────┐
   └─ 未決の点あり ─▶ 質問カードを出す                  │
         ├─ ボタン / 自由入力で回答 ─▶ 回答を親 Issue にコメントし、`planning` を付け直す（planner が計画し直す）
         └─ 回答が無い ─▶ リマインダー（回答まで子 Issue を起票しない）
                                                        ▼
同じ run の中で planner が起票し（LLM を通さない）、agent はスレッドに「こう進めます」と要約 + 親 Issue のリンクを出す
   ├─ 1件 ：親 Issue の本文に計画を足し、`planning` を外して bug などのラベル
   └─ 複数：子 Issue（sub-issue）+ manual Issue
   ▼
issue-worker ─▶ PR ─▶ CI Gate ─▶ スレッドに通知
   └─ needs_decision ─▶ スレッドで選択 ─▶ 再開
   ▼
子が全部 close ─▶ manual Issue をユーザーへ ─▶ 親を close
```

## 決定事項

### 1. ユーザーが決めるのは「何を作るか」。分割の仕方は agent に任せる

- 分割の承認は取らない。分割案はスレッドに要約と親 Issue へのリンクを出すだけ
- ユーザーに返すのは次の3つ:
  - 依頼の解釈と完了条件（大きい依頼で読み違えると手戻りが大きい）
  - 仕様上の未決の点（planner がコードを読んで初めて分かる分かれ道）
  - ユーザーにしかできない作業（manual Issue の中身。承認ではなく予告）
- 未決の点が無ければ、依頼の大小にかかわらず即座に起票する

### 2. 未決の点はボタンで答え、自由入力は LLM が解釈する

- planner は未決の点ごとに選択肢と推奨案を出す。agent はそれを質問カードにする

  ```
  ❓ 既存の通知設定画面はどうしますか？
     [A: 置き換える（推奨）] [B: 並べて残す] [任せる]
     ※ 別の案があればスレッドに返信してください
  [ 残りは全部任せる ]
  ```
- ボタン: 値に「質問 ID + 選択肢 ID」を入れ、押されたら回答を DB に書くだけ（LLM を通さない）
- 「任せる」は推奨案を選んだのと同じ扱い。`decided_by` には「agent に任せた」と残す
- 自由入力: 選択肢に収まらない返信だけ LLM が受け、`answer_question(question_id, option | custom_text)` で構造化して記録する。
  記録したら「B（古い画面は設定から隠す）で進めます」と1行返す
- 依頼の時点で「全部任せる」も選べる（投稿のボタン、または「全部任せて」と書く）。このときは質問を出さずに推奨案で進める
- 全部の質問に回答がそろったら起票に進む
- 回答が来ないときはリマインダーを送る。人間の回答（「任せる」を含む）が無い限り起票しない
- リマインダーは質問から24時間後と3日後の2回で打ち切る。打ち切った後も「自分待ちの一覧」には残す。
  送るのは平日の業務時間（JST）だけにし、外れる時刻なら次の業務時間の始まりに送る
- 回答は親 Issue に「決めたこと」として書き出し、worker はそれを前提に実装する

### 3. 子 Issue は未決の点がそろってから起票する。計画のやり取りは親 Issue で行う

- 依頼を受けたら親 Issue を1つ作り、`planning` ラベルを付けて planner を起動する。
  子 Issue は未決の点がそろってから起票する（回答待ちの間に作り直しで捨てる子 Issue を残さないため。親 1つなら捨てるものにならない）
- planner の入力は GitHub から取る。agent の DB から渡すものは無い
  - 依頼: 親 Issue の本文
  - 回答と追加の依頼: 親 Issue のコメント。agent は回答をコメントしてから `planning` を付け直す
  - 前回の調査結果（読んだファイル、変更ファイルの見立て）: planner 自身の前回の結果コメントの JSON。github-actions が書いたコメントだけを信用する
- 判断材料は原文のまま planner に渡す（agent 側で要約しない。要約は planner が計画の中で1回だけ行う）。原文だけは agent の API から取る
  - `GET {agent-api-url}/planner/references?repo=owner/name&issue=N`（Bearer `AGENT_API_TOKEN`）→
    `{ references: [{ id, title, url, content_type, download_url }] }`
  - `download_url` は API と同じオリジンに限る。checkout の中のコミットしない `.planner/references/` に原文のまま置いて読む（PDF・画像もそのまま）
  - 合計の上限（既定 600000 バイト）を超えた分は、テキストなら切り詰め、それ以外は渡さない。
    渡しきれなかった分は `truncated_references` で返し、agent が「この範囲だけ渡します」とスレッドで伝える
- planner の出力は親 Issue へのコメント（表 + JSON）。`webhook-url` があれば同じ結果を POST する
  （`X-Planner-Signature: sha256=HMAC(AGENT_WEBHOOK_SECRET, body)`）。planner のエージェントが失敗しても `status: failed` で送る
- 未決の点（questions）が空なら、planner が同じ run の中で `actions/planner-report/file.sh` で起票する（LLM を通さない）
  - トークンは agent App のもの（`AGENT_GH_APP_*`）。`github.token` で付けたラベルでは issue-worker が起動しないため。App が無ければ起票しない
  - 1件: 子を作らず、親 Issue の本文に計画を足し、`planning` を外してから `bug` などのラベルを付ける
  - 複数: 子は sub-issue として作る。依存の無いものはラベル付きで作り、あるものはラベル無しで blocked by を張る（`bug` には Bug の type を付ける）。
    manual は他のすべての子を待つ。`existing_issue` のある項目は新しく作らず、既存の Issue を子にする
  - 子 Issue の本文は「やること」（その Issue で何ができればよいか）と「確認方法」だけにする。ファイル・手順・コードは書かず、実装の仕方は worker に任せる。
    `issues[].files` は分割の判断と計画のコメントの表に使う見立てで、Issue の本文には出さない
  - 親の本文の末尾に計画の節（goal・完了条件・決めたこと・前提にした制約・子 Issue の一覧）を書き、`planning` を外す
  - 既に sub-issue があるか、Worker のラベルが付いている親では起票し直さない
  - webhook の本文の `filed` に `{ parent: { number, url }, issues: [{ key, number, url }] }` を入れる。
    未決の点が残っている、App が無い、または失敗のときは `null`
- `agent-api-url` / `webhook-url` を渡さなければ Issue だけで動く。手元で試すときはこの形で動かす（fixture は作らない）
- schema は `.github` の `schemas/`: `planner-result.schema.json`（計画）/ `planner-webhook.schema.json`（webhook の本文）/
  `planner-references.schema.json`（agent の API が返す一覧）
- 「決めたこと」「前提にした制約」は親 Issue に残る。public な repo では判断材料はリンクだけにし、
  worker も planner と同じ経路で原文を取得できるようにする

### 4. planner は GitHub Actions で動かす

- 理由: repo の checkout が要る。`.github` の `agent-run` と secrets が使える。delegate のスクリプトは `gh` だけで動く。
  調べる環境と実装する環境（issue-worker）が同じになる
- reusable の `agent-run.yml` ではなく、composite の `actions/agent-run` に直接乗せる。tier は `high`
- 起動は Issue への `planning` ラベル
- LLM には Read / Glob / Grep だけを渡し、`/proc` などの Read は deny にする。LLM の job の GitHub トークンは contents / issues の read だけで、
  コメントは別の job が書く。`AGENT_API_TOKEN` と `AGENT_WEBHOOK_SECRET` は、入力を集める step と結果を返す step にしか渡さない
- プロンプトは固定の文にし、最初に判断材料を決まった順で Read させる。ただし run をまたいでキャッシュが効くのは TTL（5分）の中だけ
- 弱いところ: 起動に数十秒〜1分かかり、質問の往復ごとに新しい run になる
- 速さは問題になってから対処する。そのときは planner の実行時間を「runner の起動と checkout / コードの探索 / 往復のやり直し」に分けて測り、効く順に:
  1. 環境を温めたままにする（clone 済みのコンテナを保持、往復の間はセッションを生かす）。Cloudflare の Sandbox / Containers、self-hosted runner、Managed Agents
  2. repo の地図（構成・責務・入口・機能とファイルの対応）を main への push ごとに生成し、planner が最初に読む
  3. planner の実行中に、Haiku が地図だけを見て速報を返す
  4. 小さい依頼は effort を下げる。Opus 5.5 の fast mode（出力最大 2.5 倍速、料金 2 倍）
- コード RAG は計画には使わない（取りこぼしがそのまま分割の誤りになる）。会話での「どこで実装されてる？」への回答には向く

### 5. 止まったときは重要な判断だけユーザーに投げ返す

- 自動で処理する: 機械的なコンフリクト（lockfile・生成物・他の行に触れない変更）、lint / 型の修正、再試行で直る失敗
- 投げ返す:
  - 同じ処理を両側が別の意図で変えているコンフリクト
  - テストを消すか期待値を変えないと通らない（デグレの疑い）
  - 子 Issue 同士の仕様の食い違い
  - 自動修正を規定回数やっても直らない（`autofix_given_up`）
- 判断が要るかは worker 自身に申告させる。`agent-run` の出力に `needs_decision: { reason, options[] }` を足す
  （`actions/agent-run/validate-json-schema.jq` で検証している出力の拡張）
- agent はスレッドに選択肢をボタンで出し（2 と同じカード）、選ばれた内容を Issue にコメントしてラベルを付け直して再開させる
- 回答が来ないときはリマインダーを送り、回答があるまで再開しない（間隔と回数は質問カードと同じ。決定2）

### 6. 小さい依頼は子を持たない

- planner が 1件で済むと判断したら、親 Issue に bug などのラベルを付けるだけ

### 7. 実行基盤は Cloudflare Agents（Workers + Durable Objects）

- Chat SDK は `agents/chat-sdk` で Agent の中で動かす
  （https://developers.cloudflare.com/agents/agent-class/communication-channels/chat-sdk/ ）
  - `createChatSdkState()` を Chat SDK の `state` に渡すと、購読・ロック・重複排除・コールバック token などを
    Durable Object の SQLite に保存する（sub-agent `ChatSdkStateAgent`。キーの先頭2区切り = プラットフォーム + チャンネルで分割）
  - 親の Agent が `Chat` のインスタンスを持ち、webhook の受け口になる
  - webhook は Worker のエントリが `getAgentByName(env.<親>, "default")` で親 1つに渡す（例と同じ）。
    スレッドごとの状態は親の `this.subAgent(<スレッドの Agent>, <thread ID から作った名前>)` に持つ。
    `ChatSdkStateAgent` はチャンネルごとの shard になる。shard 名は Slack の thread ID `slack:<チャンネル>:<thread_ts>` の先頭2区切り
  - Slack アダプタ（`@chat-adapter/slack`）は Workers（`nodejs_compat`）で動く。手元の `wrangler dev` で次を確かめた:
    署名の検証（不正な署名は 401）、`url_verification`、`app_mention` → `onNewMention`、
    ボタン（`block_actions`）→ `onAction`、Slack API の呼び出し。
    Events API と Interactivity の Request URL は同じ1つの URL でよい
  - 連続投稿は `concurrency: { strategy: "burst", debounceMs }` でまとめる（slack-pipeline の `debounce_timers` の置き換え）
- 必要な設定: `compatibility_flags = ["nodejs_compat"]`、新しい `compatibility_date`、親 Agent の Durable Object binding と
  `new_sqlite_classes` の migration。`ChatSdkStateAgent` は Worker のエントリから re-export する
- Agent はイベントで起き、状態は SQLite に残る。時間で動く処理（質問と `needs_decision` のリマインダー、定期照合）は Agents の scheduling で書く
  - 一度きりは `this.schedule(秒 | Date, "method", payload)`、繰り返しは `this.scheduleEvery(秒, ...)`。
    予定は SQLite に残り、Durable Object の alarm で起きるので、再起動をまたいでも消えない
  - `scheduleEvery` は callback 名・間隔・payload が同じなら重複しないので、`onStart()` で呼んでよい
  - sub-agent（スレッドの Agent）の中でも使える。alarm は親が持ち、`deleteSubAgent` で sub-agent の予定もまとめて消える
  - cron は UTC で評価される。JST の業務時間に合わせる処理は `Date` で次の時刻を計算して `schedule` する
  - callback が失敗したら既定で3回まで再試行する
- 参考実装: `cloudflare/agents` の `examples/chat-sdk-messenger`（Telegram）

### 8. モデルの割り当て

| 役割                                                  | 動く場所 | モデル                                                                      |
| ----------------------------------------------------- | -------- | --------------------------------------------------------------------------- |
| 会話の応答、tool の呼び分け                           | agent    | Haiku 5.5（`claude-haiku-5-5`）                                             |
| 自由入力の回答の解釈                                  | agent    | Haiku 5.5（`answer_question` は `strict: true`）                            |
| planner（コード調査・分割・未決の点・判断材料の読解） | Actions  | Opus 5.5（`agent-run` の tier `high`）。足りなければ `max`（Fable）と比べる |
| worker / CI のレビュー                                | Actions  | `.github` の既定のまま（issue-worker は tier `high`）                       |

- `agent-run` の tier は `resolve-model.sh` で max = Fable / high = Opus / medium = Sonnet / low = Haiku に対応し、Claude Code の alias で最新世代を指す
- 「なぜこうした？」や `needs_decision` の状況説明で Haiku の質が足りなければ、その操作だけ Sonnet 5.5 に回す。tool ごとにモデルを差し替えられる作りにする
- Haiku 5.5 の effort の既定は `medium`。会話の応答は `low` と比べて決める
- Haiku 5.5 は `refusal` のサーバー側フォールバックが無い。拒否されたら「答えられませんでした」と返す

### 9. 顧客情報の原本は Google 側に置き、越境は LLM の呼び先で決める

- 前提: 顧客情報は LLM に解釈させる。シートやドキュメントごとに形式が違うので、LLM に渡す量は減らせない。
  応答は Slack / GitHub に返り、会話を続けるために DO のスレッド履歴にも残る
- 越境の判断は LLM の呼び先で決まり、Workers を使うかどうかとは関係ない
  - 越境を許容する: Anthropic API を直接呼ぶ（`inference_geo` は `us` / `global` だけで、日本は指定できない）
  - 国内処理が必要: Vertex AI か Bedrock の東京リージョンを呼ぶ
- Cloudflare 側で抑えるもの: Workers Logs に本文を出さない。不要になったスレッド履歴を消す
- つなぐデータソースは Google Drive（ドキュメント・シート・チェックシート・Meet の文字起こし）、Gmail、Slack、GitHub。
  agent で代わりが利くもの（Jira / Linear、議事録ツール、社内ナレッジ、名刺管理）と、Google と役割が重なるもの（Box / SharePoint / Outlook）はつながない。
  CRM（Salesforce など）や問い合わせ管理は今は使っていないのでつながない
- 読めるソースは許可リストで管理する（Drive の共有ドライブ・フォルダ、Gmail の対象範囲）。依頼者の OAuth で読める場所でも、許可リストの外は読まない。
  新しいソースは許可リストに足す手順を踏み、そのときに読ませる範囲と EU のデータが入っていないかを確かめる
- 顧客台帳は D1 に持たず、GCP の Firestore（`asia-northeast1`）に置く。保存場所をリージョンで保証でき、顧客情報の原本が Google 側にまとまる。
  Worker はサービスアカウントの JWT を WebCrypto で署名してトークンに替え、REST で読み書きする（Google の SDK は Node 前提で Workers では動かないことがある）。
  サービスアカウントの権限は Firestore の読み書きだけにする
- GDPR は適用外にする: EU に拠点を持たず、EU の人に向けて提供しない。許可リストのソースに EU の顧客データを置かないことを社内ルールにする。
  内容から EU の人かを判定する、Cloudflare で EU からのアクセスを遮断する、は効かない（判定は取りこぼす。webhook の送信元はデータの持ち主と関係ない）

## 判断材料の取り込み

- 会話 LLM の tool `fetch_reference(url)` で取得する
  - Slack: `conversations.replies`
  - Notion: Notion API（integration を共有したページだけ）
  - Google Docs / Sheets / Drive: Drive / Docs API。**依頼者本人の OAuth** で読む（`/connect google` で紐付け）
- 原文をそのままスナップショットとして保存する（R2）。要点の抽出とスレッドでの確認はしない。
  解釈のずれは planner の未決の点として上がってくる
- 資料が更新されたら「読み直して」で取り直す
- 依頼者が読めない資料はそこで止める
- 外部サービスの token は agent だけが持ち、planner と worker には材料を渡す

## ドキュメントの作成と書き込み

agent 内で完結する経路。承認の仕組みはコード変更と共有する。

### 基本方針: agent が作ったものは書ける、人が作ったものは読むだけ

- 「〜を管理するシート作って」に対して、agent が自分の管理場所にファイルを作り、台帳に登録して依頼者に共有する
- 作る場所は組織の共有ドライブ（例: `agent-managed`）。書き込みの主体は agent 専用アカウントで、共有ドライブの管理者にする
- 依頼者の OAuth は読むためだけに使い、書き込み（`drive.file` を含む）には使わない。
  依頼者のマイドライブにファイルが散ると台帳で管理できず、依頼者が抜けたときに agent が触れなくなるため
- 以降の「あのシート直して」は台帳から対象を解決する
- 人が作った既存のファイルは依頼者本人の OAuth で読む。直したい場合は agent の管理場所にコピーを作って編集し、差し替えは人が行う

### ファイルごとのモード

- `agent-only`: 人は閲覧とコメントだけ。変更は agent 経由
- `shared`: 人も編集できる。agent は書く前に読み直し、変更前の値を照合する

### 承認

| 操作                                                | 承認                                     |
| --------------------------------------------------- | ---------------------------------------- |
| 新規作成                                            | 不要。作ってから共有を伝える             |
| `agent-only` の書き換え                             | 自動で適用し、「元に戻す」ボタンを付ける |
| `shared` の書き換え、大きな構造変更（列の削除など） | 差分を見せてから承認                     |

- 承認できるのは、依頼者本人かつ、そのファイルの編集権限を持つ人

### 書き込みの流れ

```
変更案を作る（範囲・変更前 → 変更後）─▶ 必要ならスレッドで承認
   ▼
適用の直前に、対象範囲が変更前の値のままか照合
   ├─ 一致   ─▶ batchUpdate で1回にまとめて適用
   └─ 不一致 ─▶ 読み直して案を作り直す
   ▼
「元に戻す」ボタン付きで完了を通知（変更前の値は DB に保存）
```

- 数式のセルは、明示的に指示されたときだけ値で上書きする
- 大きな変更は新しいタブやコピーに書き、差し替えは人に任せる
- 対象: Google Sheets / Docs、Notion のページとデータベースの属性

### 共有と片付け

- 既定の共有先は依頼者だけ。チャンネル全体や他の人には頼まれたときに共有する
- 共有先は組織のドメイン内に限る
- 親 Issue が close したら、紐付くファイルをアーカイブ（閲覧のみ）にする

## スレッドに投稿された資料の取り込み

- agent が関わっているスレッドへの投稿から、リンクと Slack にアップロードされたファイルを検出し、台帳（`files`）に `origin: posted` として登録する
- 登録はメタ情報（タイトル・種類・投稿者・投稿日時・元メッセージへのリンク）だけ。中身は使うときに取りに行く
- 同じ URL は1件にまとめ、紐付くスレッドを増やす
- 権限:
  - 中身は、その時点で依頼した人の権限で読む。読めなければ「権限がない」と返す
  - public な repo の親 Issue に載せるのはリンクだけ
- Slack に直接アップロードされたファイルは、`fetch_reference` で使ったときだけ原文のスナップショットとして R2 に保存する（判断材料と同じ扱い）。
  使わないファイルまで保存すると、要らない顧客情報を抱えることになるため。使う前に Slack の保存期間で消えたら「消えている」と返す
- 計画への反映:
  - 起票前（回答待ち）に資料が増えたら「資料が追加されました。案に反映しますか？」と聞く
  - 起票後に増えたら、影響しそうな子 Issue を挙げて修正するかを聞く
- 「やっぱり A 案で」のような決定は、最初は agent への返信やボタンで明示されたものだけを `decisions` に入れる

## チャットの入出力: Chat SDK

Slack 以外（Teams など）にも広げられるよう、チャットの入出力は Chat SDK（`vercel/chat`）で書く。
最初に動かすのは Slack だけ。Teams はアダプタ（`@chat-adapter/teams`）を足して対応する。

- Teams の導入の手間:
  - Entra のアプリ登録・クライアントシークレット・Azure Bot の登録・Teams チャネルの設定は Teams CLI（`teams app create`）で一度に作れる。
    組織内だけで使うので SingleTenant にし、`TEAMS_APP_TENANT_ID` を設定する
  - アプリのパッケージを Teams にアップロードする（組織で配るなら Teams 管理センターでの許可が要る）
  - スレッドの履歴の取得（`fetchMessages`）には RSC の `ChannelMessage.Read.Group` / `ChatMessage.Read.Chat` を付ける（管理者の同意は不要）。
    DM の履歴は `Chat.Read.All` と管理者の同意が要るので、DM の履歴は読まない
  - RSC を付けると、メンションなしでもチャネルの全メッセージが届く。メンションか agent が関わるスレッド以外は捨てる
  - 未対応: スラッシュコマンド、select menu、単一メッセージの取得。ボタンと Adaptive Card は使える
  - Workers で動くかは未確認。足すときに `wrangler dev` で Slack と同じ項目を確かめる

- SDK が持つ:
  - メンション・スレッドの受信、投稿、編集
  - 質問カード・選択肢のボタン（カード。Slack では Block Kit、Teams では Adaptive Card に変換される）と、押されたときのイベント
  - 各プラットフォームの署名検証
- agent が持つ:
  - 判断材料の取得（`fetch_reference`）。Slack スレッドの URL も取得元のひとつとして扱う。取得元は Slack / Teams（Graph API）/ Notion / Google
  - ユーザーの紐付け（`user_links`）
  - repo とチャンネルの紐付け。この repo の設定ファイルで明示する（Teams では命名規則が使いにくいため）。
    agent からも「このチャンネルは owner/name で」と頼めば直せる。agent は設定ファイルを変える PR を出し、merge とデプロイの後に効く
- ID: スレッドは SDK の thread ID（プラットフォームを含む文字列）、ユーザーは「プラットフォーム + ユーザー ID」で持つ
- GitHub アダプタを使えば、Issue / PR のコメントでも同じ会話 agent と話せる（Slack で始めた依頼の続きを PR で指示する、など）

## コンポーネント（案）

- **会話 agent**: Cloudflare Agent。チャット（Chat SDK 経由）のイベントと GitHub / CI の webhook で起き、DB とスレッドから状況を組み立て直して tool を呼ぶ
  - tool: 登録者にだけ、スレッドの状態（チャンネルの紐付け・依頼の有無と状態・開いている質問と決定）に合うものを出す。
    出さない tool は、ユーザーに頼まれたときに返す理由を `thread_state` の `unavailable_tools` に入れる
    - 依頼と回答: `propose_plan`（親 Issue を作り、`planning` ラベルで planner を起動）/
      `answer_question`（自由入力の回答を記録し、親 Issue にコメントして `planning` を付け直す。そろっていれば planner がそのまま起票する）/
      `answer_decision`（`needs_decision` に文で答え、worker を再開する）
    - 直す・やり直す: `replan`（理由を親 Issue にコメントして planner を走らせ直す。起票済みは子が manual だけのときに限り、manual を取り下げて最初から計画させる）/
      `retry`（起票済みの依頼の Issue の worker ラベルを付け直す。指示があれば Issue と開いている PR にコメントする）
    - 止める: `cancel_request`（計画中・回答待ちの依頼を取り消し、親 Issue を not_planned で閉じる）/
      `pause_reminders`（依頼のリマインダーを止める・日時まで延ばす・再開する）
    - 確かめる: `read_tree`（親と子 Issue の状態・ラベル・実行中の planner / issue-worker・待っている Issue）
    - 判断材料: `fetch_reference`（計画中・回答待ちの依頼に足す・読み直す）/ `list_references`（親 Issue があれば状態を問わず一覧）/
      `remove_reference`（計画中・回答待ちの依頼から外す）
    - 人とチャンネル: `register_user`（登録と GitHub login の訂正）/ `unregister_user` / `hand_over_request`（依頼者の変更）/
      `link_channel` / `unlink_channel`（channels.json を変える PR を出す）/ `connect_google`
    - 資料の作成: `create_notion_page` / `create_google_doc` / `create_google_sheet` / `create_google_slides`
    - まだ無い: Issue への任意のラベル・コメント（`label` / `comment`）、既存の資料の編集（`propose_edit` / `apply_edit` / `revert_edit` / `list_files`）
- **planner**: `.github` に置く workflow（`actions/agent-run` の上）。親 Issue の `planning` ラベルで起動し、
  分割案と未決の点（選択肢 + 推奨案）を親 Issue のコメントと webhook で返す。未決の点が無ければ子 Issue の起票まで行う
- **planner 用の API**: `GET /planner/references`（判断材料の一覧と原文の取得先）と、planner の結果を受ける webhook（署名を検証する）
- **ボタンの処理**: Chat SDK のアクションのイベントで、回答を DB に書く。LLM を通さない
- **リマインダー**: 回答待ちの質問と `needs_decision` に、Agents の scheduling で送る
- **通知**: `issue-worker` / `ci-gate` の結果は呼び出し側の post-json action が `POST /webhooks/results` に送る。
  run の開始と終わり、ラベル、Issue のクローズ、PR の merge は agent App の webhook（`POST /webhooks/github`）で受ける
- **DB**（テーブル案）
  - 置き場所:
    - スレッド単位の状態（`plan_drafts` / `questions` / `decisions` / `edits` など）: スレッドごとの Agent の SQLite
    - 横断して引く情報（`threads` / `files` / `file_links` / `user_links` / `runs`、repo の対応）: D1
    - Chat SDK の状態: `createChatSdkState()`（Durable Object の SQLite）
  - `threads`: thread ID（Chat SDK）↔ repo ↔ 親 Issue
  - `plan_drafts`: thread, repo, 親 Issue, version, items(JSON), delegate_all（全部任せるか）,
    status（waiting / filed / cancelled）。前回の調査結果は planner が親 Issue のコメントから取るので持たない
  - `questions`: draft, question, options(JSON), recommended, answer, answered_by（ユーザー / 任された agent）, reminded_at
  - `files`: 台帳（agent が作ったもの + 投稿されたもの）。
    source（Sheets / Docs / Notion / Slack ファイル / Slack スレッド）, external_id, url, title, origin（agent-created / posted）,
    mode（agent-only / shared / read-only）, purpose, schema（シートの列の定義）, posted_by, posted_at, shared_with, status（active / archived）
  - `file_links`: file ↔ thread / 親 Issue
  - `references`: file, thread, snapshot_key（R2 上の原文）, size, fetched_at, fetched_as（誰の権限で読んだか）
  - `edits`: file, range, before, after, status（proposed / applied / reverted）, approved_by, applied_at
  - `decisions`: issue / PR / thread, reason, options, chosen, decided_by
  - `user_links`: 登録ユーザー。プラットフォーム + ユーザー ID ↔ GitHub login ↔ Google OAuth token
  - `runs`: 実行中の planner / issue-worker。repo, issue, workflow run ID, started_at, finished_at, status
  - `posted_by` / `approved_by` / `decided_by` も「プラットフォーム + ユーザー ID」

## セキュリティ

- secrets はスクリプト（決まった手順の step）の中だけで使い、LLM の実行環境に置かない
- 外部の資料から仕込まれた実装は CI Gate のレビューが差分として検知する。追加の対策は入れない
- 会話 agent の tool は既存の制約で十分（共有先は組織のドメイン内、`shared` の書き換えは承認、起票は人間の回答後）
- **未修正: issue-worker では GitHub token が LLM から見えている。**
  claude-code-action は `github_token` を Claude のプロセスの `GH_TOKEN` / `GITHUB_TOKEN` に入れ、issue-worker は agent App の書き込みトークンを渡している。
  `Bash(gh:*)` なら `gh auth token`、`Bash(cat:*)` なら `cat /proc/self/environ` で読める。
  `tool-policy.sh` のパス検査は Codex の hook にしか使われておらず、`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` も有効になっていない
  （planner はこれを避けた作り。決定4を参照）

## 運用の決定事項

### 依頼できる人は登録制

- agent にユーザーを登録し、登録された人だけが依頼・質問への回答・manual Issue の close をできる
- 登録は、登録済みのユーザーがスレッドで agent に頼んで行う（例: 「@agent @taro を登録して。GitHub は taro」）。最初の1人は設定で入れる
- 登録時に GitHub アカウントを紐付ける（`user_links`）
- 質問に回答できるのは依頼者に限らず、登録者なら誰でもよい

### 途中での中止・方針変更

- 中止: 計画中・回答待ちの依頼は `cancel_request` で取り消す。`planning` を外して親 Issue を not_planned で閉じ、
  依頼を cancelled にするので、同じスレッドで新しい依頼を受けられる。
  起票済みの依頼は取り消さない（子 Issue を閉じる・作業中の PR を draft に戻すのは GitHub で人が行う）
- 方針変更: `replan` で、理由と変えたい点を親 Issue にコメントして planner を走らせ直す。
  回答待ちの質問への答え（答え直しを含む）は `answer_question`、それ以外のやり直し・依頼の追記・planner に送った後の回答の訂正は `replan`
  - 計画中（planner の失敗の後を含む）・回答待ち: そのまま計画し直す。回答待ちは計画中に戻る
  - 起票済み: 子 Issue がすべて manual で、親 Issue が開いていて worker のラベルが無いときだけ。
    manual を閉じて sub-issue から外し、親 Issue の本文から計画の節を消して、最初から計画させる。
    作業が始まっている（manual 以外の子がある）依頼は計画し直さず、新しいスレッドで依頼し直してもらう。
    残りの子 Issue だけを計画し直すことはしない
- worker のやり直し: 起票済みの依頼の Issue は `retry` で worker のラベルを付け直す。実行中・起動待ちの run がある Issue、閉じた Issue、
  worker のラベルが無い Issue（blocked by を待っている、manual）は断る
- 依頼の引き継ぎ: `hand_over_request` で依頼者を替える。リマインダーと完了の受け渡しは新しい依頼者に届く

### 取りこぼしの回復: 実行中の登録 + 実行中があるときだけ定期照合

- issue-worker と planner の開始と終わりは、agent App の webhook の `workflow_run`（`run-name` の `<workflow> #<issue> <label>`）で受ける
- agent は実行中の一覧（`runs`）を持ち、1件以上あるときだけ定期照合を schedule する。0件になったら止める
- 定期照合で拾うもの:
  - 開始したのに終わりの通知が来ない run（GitHub の run の状態を見て、失敗ならスレッドに知らせる）
  - 起票してラベルを付けたのに、一定時間たっても開始の通知が来ない Issue（workflow が起動していない）
  - Issue / PR の状態と DB のずれ
- 間隔は5分（`scheduleEvery(300)`）。ラベルを付けてから10分たっても開始の通知が来なければ、workflow が起動していないとみなす
  （runner の起動は通常1分以内のため）

### 完了の定義

- manual 以外の子 Issue（子なしなら親 Issue）がすべて merge で閉じたら、実装は完了
- 完了したら manual Issue をユーザーに渡す。manual Issue は Slack のボタンからも閉じられる
- manual Issue が閉じたら親 Issue を閉じる

### slack-pipeline から引き継ぐ範囲を棚卸しする

- Sentry のアラートの Issue 化、Notion からの起票、レビュー待ちのリマインド、リリースの通知を使っているかを確認し、移すものを決める
- `/custom/webhook` の呼び出し元は org（`omni-stove`）の repo のコードに無い（GitHub の code search、既定ブランチ）。
  repo の外（手元のスクリプトや外部サービス）から呼ばれているかは、slack-pipeline の Workers のログで `type` ごとに確かめ、来ていない `type` は移さない

## 機能の候補

優先度高:

- **進捗を1つのメッセージで見せる**: スレッドの先頭のメッセージを書き換えて
  「#12 完了 / #13 作業中 / #14 は #12 待ち / あなたの番: なし」を出す
- **自分待ちの一覧**: 自分の回答待ちの質問と、自分がやる manual Issue を DM やホーム画面に集める
- **プレビューでの確認**: PR のプレビュー URL と子 Issue の「確認方法」を並べ、確認できたら押すボタンを付ける

あると便利:

- **「なぜこうした？」に答える**: PR の差分・`decisions`・Issue を読んで、スレッドで設計判断を説明する
- **手元に引き取る**: 「手元でやる」ボタンで子 Issue をワーカーから外し、手元で Claude Code を開くコマンドを返す（delegate の `ISSUE_WORKER=off` と同じ考え方）
- **よく選ばれる回答を覚える**: 同じ repo で毎回同じ選択肢が選ばれるなら、repo の文脈ファイルに規約として足す PR を提案する
- **依頼ごとのコスト**: planner と worker の実行時間やトークンを集計し、完了時に添える

## 最初の一歩

1. planner workflow（`.github` の `planner-workflow` ブランチで実装中）
2. 会話 agent の最小構成（Cloudflare Agents + Chat SDK + Slack アダプタ。`examples/chat-sdk-messenger` を下敷きにする）:
   スレッド → 親 Issue + `planning` → 質問カード → 回答をコメントして計画し直す（そろえば planner が起票）→ `filed` をスレッドに出す。planner 用の API と webhook もここで作る
3. 通知と `needs_decision` を足す
4. 判断材料の取り込み（Slack → Notion → Google の順）と、スレッドに投稿された資料の台帳への登録
5. ドキュメントの作成と書き込み（agent が作ったファイルから始める）
