# 設計で採らなかった案

## 依頼と計画

- **分割の承認を取らない。** ユーザーが決めるのは何を作るかで、分割の仕方は agent に任せる。返すのは依頼の解釈と完了条件、仕様上の未決の点、ユーザーにしかできない作業だけにする
- **子 Issue を回答前に起票しない。** 回答待ちの間に作り直すと、捨てる子 Issue が残る。親 Issue 1つなら捨てるものにならない
- **判断材料を agent 側で要約しない。** 要約は planner が計画の中で1回だけ行い、解釈のずれは planner の未決の点として上がってくる
- **ボタンの回答に LLM を通さない。** 値に質問 ID と選択肢 ID を入れ、DB に書くだけにする。LLM が受けるのは選択肢に収まらない自由入力だけ

## 取りこぼしの回復

- **定期照合を常時は回さない。** 実行中の run が1件以上あるときだけ schedule し、0件で止める
- **開始の通知を待つのは10分まで。** runner の起動は通常1分以内なので、ラベルを付けて10分たっても届かなければ workflow が起動していないとみなす
- **JST の業務時間に合わせる処理を cron で書かない。** Agents の cron は UTC で評価されるので、次の時刻を計算して一度きりの予定を入れる

## 止まった Issue と PR

- **worker や CI Gate に結果を送らせて知るのを待たない。** 何も変更しなかった worker も、自動修正を諦めた CI Gate も Issue や PR に決まった文面でコメントするので、App が受け取る `issue_comment` から読む。上流の workflow を変えずに済む
- **止まった PR の修正のやり直しに worker を使わない。** worker は base から作り直して PR のブランチをマージするので、base とのコンフリクトをそのまま持ち込む。repo の `fix-request.yml`（omni-stove/.github の install.sh `--fix` が入れる）を dispatch し、CI Gate と同じ自動修正に base とのコンフリクトの解消から頼む
- **止まった PR の修正のやり直しに空のコミットを積まない。** コンフリクトしている PR では GitHub が `pull_request` の workflow を起動しないので、push しても CI Gate の自動修正も解消も始まらない。実行中かどうかは head のコミットでは分からないので、`fix-request.yml` の run の名前（`fix-request #<PR 番号>`）で見分ける

## チャット

- **Slack の API を直接叩かない。** Chat SDK で書き、Teams などはアダプタを足して広げる
- **repo とチャンネルを命名規則で紐付けない。** Teams では命名規則が使いにくいため、設定ファイルで明示する
- **公開チャンネルの外では操作を受け付けず、その外のスレッドを判断材料にも取らない。** 依頼・回答・判断材料は Issue と PR に出るので、非公開チャンネルや DM の中身が、そこに入っていない人にも見えてしまう
- **Discord の Gateway を Chat SDK のリスナーで受けない。** リスナーは discord.js の `ws` で Node の http upgrade を使い、Workers では動かない。Durable Object が Workers の WebSocket で Gateway につなぎ、届いた投稿を `/webhooks/discord` に転送する。Cron は公開 URL を知らないので、転送先は `GET /` か Discord の interaction を受けたときの URL を覚えて使い、5分ごとの Cron はつながっているかを確かめるだけにする
- **Teams のチャンネル直下への投稿に、受け取った activity の service URL を覚えておかない。** 定時の投稿には元になる activity が無い。チャンネル ID と service URL（`TEAMS_SERVICE_URL`、無ければ既定の URL）からスレッド ID を組み立てる
- **Teams のチャンネルに添付されたファイルは読まない。** bot には中身が渡らず、チームの SharePoint から読むにはテナント全体の `Files.ReadWrite.All` が要る。読めない理由を返して、ほかの投稿には答える

## 判断材料と顧客情報

- **Slack にアップロードされたファイルを投稿時に保存しない。** 判断材料として使ったときだけ R2 にスナップショットを取る。使わないファイルまで保存すると、要らない顧客情報を抱えることになる
- **越境を Workers を使うかどうかで判断しない。** 越境は LLM の呼び先で決まる。Anthropic API は処理する地域に日本を指定できないので、国内処理が必要なら Vertex AI か Bedrock の東京リージョンを呼ぶ
- **顧客台帳を D1 に置かない。** GCP の Firestore の東京リージョンに置けば、保存場所をリージョンで保証でき、顧客情報の原本が Google 側にまとまる
- **Google の SDK を使わない。** Node 前提で Workers では動かないことがある。サービスアカウントの JWT を WebCrypto で署名し、REST で呼ぶ
- **GDPR への対応として、EU の人の判定や EU からのアクセスの遮断はしない。** 内容からの判定は取りこぼし、webhook の送信元はデータの持ち主と関係ないので効かない。代わりに EU に拠点を持たず、EU の人に向けて提供せず、許可リストのソースに EU の顧客データを置かない
- **代わりが利くデータソースはつながない。** Jira / Linear、議事録ツール、社内ナレッジ、名刺管理は agent で代わりが利き、Box / SharePoint / Outlook は Google と役割が重なる。CRM や問い合わせ管理は使っていない

## セキュリティ

- **secrets を LLM の実行環境に置かない。** 決まった手順の step の中だけで使う
- **外部の資料から仕込まれた実装への追加の対策は入れない。** CI Gate のレビューが差分として検知する
