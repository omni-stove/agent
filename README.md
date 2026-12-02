# agent

Slack・Teams・Discord のチャットで頼まれた仕事を、そのまま会話で進める agent。スレッドで `@agent` に話しかけて使う。

- [使い始める](#使い始める)
- [開発の依頼](#開発の依頼) / [似た依頼がほかのスレッドにあるとき](#似た依頼がほかのスレッドにあるとき) / [スレッドでのやり取り](#スレッドでのやり取り) / [開発状況の確認](#開発状況の確認)
- [ドキュメントの作成](#ドキュメントの作成) / [経費の申請](#経費の申請) / [店探し](#店探し) / [店の予約](#店の予約) / [宿の空室検索](#宿の空室検索) / [投稿の検索](#投稿の検索) / [Web 検索](#web-検索)
- [セットアップ](#セットアップ) / [手元で動かす](#手元で動かす) / [eval](#eval) / [運用指標](#運用指標)
- 採らなかった案: [docs/design-decisions.md](docs/design-decisions.md)

図の六角形（シーケンス図ではノート）は、agent から依頼者に渡り、本人が agent の外で行う作業。

## 使い始める

```mermaid
flowchart TD
    A["@agent に話しかける"] --> B{"使う機能"}
    B -- "会話・Web 検索・店探し・予約・<br/>宿探し・ドキュメントの作成・<br/>Google や freee との連携" --> C["GitHub との連携なしで使える"]
    B -- "開発の依頼・チャンネルの紐付け" --> D{"GitHub と連携済みか"}
    D -- "まだ" --> E["GitHub の login を聞かれる"]
    E --> F["@agent GitHub は #lt;GitHub の login#gt;<br/>（連携済みの人はメンションで<br/>ほかの人も連携できる）"]
    F --> G["使える"]
    D -- "済み" --> G
    G --> H{"repo に紐付いたチャンネルか"}
    H -- "いいえ" --> I["@agent このチャンネルを<br/>owner/name に紐付けて"]
    I --> J["channels.json を変える PR ができる"]
    J --> K{{"PR を merge する"}}
    K --> L["開発の依頼ができる"]
    H -- "はい" --> L
```

Bot を使えるかは、GitHub との連携ではなくチャットの所属で決まる。所属していない人の投稿やボタンには、返事もリアクションもせず、ログにだけ残す。

GitHub との連携（チャットのユーザーと GitHub の login の登録）は、Google・freee との連携と並ぶもので、repo と依頼を扱う操作（開発の依頼、依頼の資料・進み具合・やり直し、PR の確認、チャンネルの紐付け、ほかの人の GitHub の登録と解除）にだけ要る。どれが要るかは「何ができる？」と聞くと出るヘルプに書かれる。GitHub の連携を解除しても、Google・freee との連携は残る。

| プラットフォーム | 使える人                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack            | workspace のメンバー。ゲスト（マルチ・シングルチャンネル）は `SLACK_ALLOW_GUESTS=true` のときだけ                                                                |
| Discord          | `DISCORD_GUILD_ID` の guild のメンバー（DM でも guild のメンバーかで決まる）。`DISCORD_ALLOWED_ROLES` にロール ID をカンマ区切りで書くと、そのどれかを持つ人だけ |
| Teams            | `TEAMS_APP_TENANT_ID` の tenant の人                                                                                                                             |

所属は5分ごとに確かめ直すので、外した人はしばらくのあいだ使えることがある。Slack や Discord の API が答えないときは、使えない側に倒す。

## 開発の依頼

```mermaid
flowchart TD
    A["スレッドで @agent に依頼する"] --> B["「計画しています: 親 Issue のリンク」と返る"]
    B --> C{"planner が repo のコードと資料を読み、<br/>決めてほしい点があるか"}
    C -- ある --> D["質問カードが出る<br/>選択肢のボタン / 任せる / 残りは全部任せる"]
    D --> E{"答える"}
    E -- "ボタンを押す" --> F["回答が親 Issue に書かれ、<br/>planner が計画し直す"]
    E -- "スレッドに言葉で返信" --> F
    E -- "答えない" --> R["24時間後と3日後に<br/>リマインダーが届く"]
    R --> E
    F --> C
    C -- "ない / 全部任せた" --> G["「こう進めます」と計画の要約と<br/>Issue の一覧がスレッドに出る"]
    G --> H["worker が Issue ごとに実装し、PR を作る"]
    H --> I["PR を作った・merge した・<br/>次の Issue に着手できる、をスレッドに知らせる"]
    H --> J{"worker が判断に迷った /<br/>何も変更せずに終わった /<br/>CI の自動修正やコンフリクトの解消で直らなかった"}
    J --> K["判断カードが出る<br/>選択肢 / Issue を閉じる / 修正をやり直す / 手元で引き取る"]
    K -- "選ぶ・返信する" --> H
    K -- "手元で引き取る" --> O{{"その Issue を手元で実装する"}}
    K -- "答えない" --> R2["リマインダーが届く"] --> K
    H --> P["PR の preview がデプロイされると<br/>URL と変わった画面の<br/>スクリーンショットをスレッドに出す"]
    I --> L["子 Issue がすべて閉じると<br/>「実装が終わりました」カード<br/>（Sentry を紐付けていれば<br/>merge 前後のエラー数を添える）"]
    L --> M{{"manual Issue の作業を済ませる"}}
    M --> M2["「完了にする」を押す"]
    M2 --> N["manual Issue と親 Issue が閉じ、<br/>「依頼が完了しました」"]
```

## 似た依頼がほかのスレッドにあるとき

```mermaid
flowchart TD
    A["@agent に依頼する"] --> B{"同じ repo の最近の依頼に<br/>同じ作業・重なる作業があるか"}
    B -- ない --> P["そのまま計画を始める"]
    B -- ある --> C{"その依頼の進み具合"}
    C -- 計画中 --> D["その依頼のスレッドで<br/>足すよう案内する"]
    C -- "該当の Issue が未着手" --> E["その Issue に追記するか聞く"]
    C -- "該当の Issue が実装中・PR あり" --> F["merge 後に始める<br/>続きの依頼にするか聞く"]
    C -- "完了 / Issue がすべて閉じた" --> G["済んでいることを示し、足りない点だけを<br/>planner を通さず worker に渡すか聞く"]
    C -- 見送り --> H["見送られたことを示し、<br/>それでも進めるか聞く"]
    G -- "worker に渡す" --> W["続きにする依頼のリンクを添えた親 Issue に<br/>implementation を付け、worker が実装する"]
    E & F & G & H -- "別の依頼として進める" --> P2["関連する依頼のリンクを添えて<br/>計画を始める"]
```

## スレッドでのやり取り

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as GitHub

    U->>A: @agent 通知設定を1画面にまとめて + 資料のリンク
    A->>G: 資料を読み、親 Issue を作る
    A-->>U: 計画しています: #42
    G-->>A: 決めてほしい点が2件ある
    A-->>U: 質問カード
    U->>A: ボタンを押す / 「B で、ただし古い画面は隠して」
    A->>G: 決めたことを親 Issue に書き、計画し直させる
    G-->>A: #43, #44, manual #45 を起票した
    A-->>U: こう進めます + Issue の一覧
    G-->>A: #43 の PR ができた / merge した
    A-->>U: 進捗の通知
    G-->>A: #44 の worker が判断を求めている
    A-->>U: 判断カード
    U->>A: 選ぶ
    A->>G: 決めたことを書き、worker を再開
    G-->>A: manual 以外がすべて閉じた
    A-->>U: 実装が終わりました。残りは #45 [完了にする]
    Note over U: #45 の作業を済ませる
    U->>A: 完了にする
    A->>G: #45 と #42 を閉じる
    A-->>U: 依頼が完了しました
```

## 開発状況の確認

```mermaid
flowchart TD
    A["repo に紐付いたチャンネルで<br/>@agent 開発状況は？"] --> B["open な PR を、止まっているものから順に<br/>状態つきのカードで返す"]
    S["平日の朝 8 時（JST）"] --> T["紐付いた各チャンネルに<br/>同じカードを投稿する<br/>（open な PR が無ければ出さない）"]
    T --> C
    M["平日の朝 8 時（前の営業日の朝から）<br/>金曜 18 時（直近 7 日）"] --> N["期間内に merge された PR の件数と<br/>何が変わったかの要約を紐付いた各チャンネルに投稿する<br/>（1 件も無ければ出さない）"]
    P["依頼スレッドの無い PR（手元で作ったものなど）を<br/>CI Gate が止めた"] --> Q["紐付いたチャンネルに、作者と担当を<br/>メンションしてその PR のカードを投稿する"]
    Q --> D
    B --> C{"コンフリクト / 自動修正で直らず<br/>止まっている PR がある"}
    C -- ある --> D["「#12 の修正をやり直す」ボタン"]
    D -- 押す --> E["コンフリクトの解消と自動修正を<br/>走らせ直す"]
    C -- ない --> F["一覧だけ"]
```

## ドキュメントの作成

```mermaid
flowchart TD
    A["スレッドに内容を書き、@agent に作成を頼む"] --> B{"作る先"}
    B -- Notion --> C["リンクを渡した Notion のページか<br/>データベースの下にページを作る"]
    B -- Google --> D["依頼者の Google Drive に<br/>Docs / Sheets / Slides を作る"]
    C --> E["作ったページ・ファイルのリンクがスレッドに返る"]
    D --> E
```

## 経費の申請

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant F as freee

    U->>A: @agent これを経費に + 領収書の画像
    opt freee と連携していない
        A-->>U: 連携のリンク
        Note over U: freee にログインして連携を許可する
    end
    opt 日付・金額・店が投稿にも領収書にも無い
        A-->>U: 足りないものを聞く
        U->>A: 答える
    end
    A->>F: 日付・金額・店・経費科目で経費申請の下書きを作る
    A-->>U: 下書きのリンク
    Note over U,F: freee で中身を確かめて申請する
```

## 店探し

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant H as ホットペッパーグルメ

    U->>A: @agent 新宿で個室のある焼き鳥屋を探して
    A->>H: 地名・ジャンル・条件で店を調べる
    H-->>A: 合う店
    A-->>U: 店名・ジャンル・予算・アクセスと店のページのリンク + ホットペッパーのクレジット表記
    Note over U: 空席を確かめ、予約したい店の<br/>予約サイト（TableCheck など）のページを探す
    U->>A: 予約ページのリンクを送る（→ 店の予約）
```

## 店の予約

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant E as errand（Browser Run）
    participant G as Gmail / Calendar

    U->>A: @agent この店を 12/24 19時台に2人で予約して + 予約ページのリンク
    A->>E: 空きを調べる
    E-->>A: 19:00 / 19:30 / 20:00
    A-->>U: 空いている枠（カレンダーと重なる枠には印）
    U->>A: 19:30 で。名前と電話番号
    A->>E: 予約ページに入力し、送信の手前で止める
    E-->>A: 入力済みの画面
    A-->>U: 承認カード（内容・画面・[予約する] [やめる]）
    alt 依頼者が「予約する」を押す（文字での「確定して」では確定しない）
        A->>E: 確定する
        alt 確定した
            E-->>A: 予約番号
            alt Google の連携に gmail.readonly と calendar.events がある
                A->>G: 確認メールを照合し、予定を入れる
                A-->>U: カードを「予約しました」に書き換え、予約番号とカレンダーのリンクを報告
            else 無い
                A-->>U: 予約番号と、「Google と連携して」の頼み直し
            end
        else 確認コードが要る
            E-->>A: SMS かメールにコードを送った
            A-->>U: 「届いたコードをスレッドに返信してください」
            Note over U: SMS かメールでコードを受け取る
            U->>A: 482913
            A->>E: コードを送る
            E-->>A: 予約番号
            A-->>U: 予約番号とカレンダーのリンクを報告
        else 押すまでに空きが変わった
            E-->>A: 近い空き枠
            A->>E: その枠で入力し直す
            A-->>U: 同じカードを新しい条件で出し直す
        end
    else CAPTCHA・事前決済・ログイン・電話のみ・未対応のサイト
        E-->>A: 引き継ぎ
        A-->>U: 理由と、入力済みの予約ページのリンク
        Note over U: 予約ページで続きを入力して予約する
    end
    U->>A: やっぱりキャンセルして
    A->>E: 予約サイトで取り消す
    A->>G: 予定を消す
    A-->>U: 取り消しました
```

## 宿の空室検索

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant R as 楽天トラベル

    U->>A: @agent 来週の金曜から1泊、2人で新宿の近くの宿を探して
    alt 地名が1つの地区に決まらない
        A-->>U: 候補の地区を並べて、どれか聞く
        U->>A: 新宿・中野・荻窪・四谷
    end
    A->>R: 日程・人数・地区で空室を調べる
    R-->>A: 空きのある宿とプラン
    A-->>U: 宿・プラン・食事・合計料金（円）と予約ページのリンク + 楽天のクレジット表記
    Note over U,R: リンクから楽天トラベルで予約する
```

## 投稿の検索

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant C as Slack / Discord

    U->>A: @agent 先月のリリースの話どこだっけ
    A->>C: キーワードと期間で検索する（1回で Slack は20件、Discord は25件まで）
    C-->>A: 見つかった投稿
    A-->>U: 答えと投稿のリンク
```

検索できるのは、所属している人なら誰でも読める投稿だけ。

| プラットフォーム | 検索する範囲                                                                                         | 使える条件                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Slack            | workspace の公開チャンネル（非公開チャンネルと DM は含まない）                                       | `@agent` をつけた投稿で頼む（Slack が検索に要る `action_token` をその投稿にだけ付けるため） |
| Discord          | `@everyone` が「チャンネルを見る」と「メッセージ履歴を読む」を持つチャンネルと、その中の公開スレッド | なし。一部のロールだけのチャンネルは、そのロールの人が頼んでも検索しない                    |
| Teams            | 検索しない                                                                                           |                                                                                             |

Discord がサーバーの投稿の索引をまだ作っていないあいだは、少し待ってからやり直すよう返す。

## Web 検索

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as Web

    U->>A: @agent 〇〇の最新版はいつ出た？ / この記事を要約して（URL）
    A->>W: 調べる（Claude の Web 検索、1回の返答で3回まで）・ページを読む
    W-->>A: 検索結果・ページの本文
    A-->>U: 答えと出典のリンク
```

読めるのはログインのいらない公開ページで、URL は投稿・スレッドの履歴・検索結果に出たものに限られる。agent だと名乗って取りに行き、断られたページ（401・403・429・ボットの確認画面）や PDF・JavaScript で描くページは読まずに、本文を貼るかファイルで送るよう頼む。Slack・Notion・Google・Figma・Sentry のリンクはこれまでどおり専用の読み方で読む。

## セットアップ

```sh
make setup
```

続けて `env` skill を実行し、使うチャットと連携先の設定と secrets を揃える。

デプロイごとに使わない機能は、`DISABLED_TOOLS` に機能グループ（`documents`・`expenses`・`bookings`・`hotels`・`restaurants`・`web`・`chat_search`）をカンマ区切りで書くと、会話にもヘルプにも出なくなる。`discord:bookings` のようにプラットフォーム名を前に付けると、そのプラットフォームでだけ止まる（例: `DISABLED_TOOLS="expenses, discord:bookings"`）。プラットフォーム名を書き間違えた項目は、止め漏れを避けるため全プラットフォームでそのグループを止め、警告ログに出す。

## 手元で動かす

```sh
make dev          # agent の Worker
make dev-errand   # 予約を試すときに並べて起動する errand の Worker
```

ほかのコマンドは `mise tasks` で一覧できる。

## eval

本物のモデルを固定のケースで動かし、振る舞いを採点する。API の料金がかかるので `make test` には入れず、手で回す。外への書き込みは起きない。

- `make eval-conversation`: 会話が正しい tool を正しい引数で呼び、適切に返信するか
- `make eval-documents`: 作った文書が投稿に書かれたことだけから書かれているか（捏造・欠落が無いか）

```sh
make eval-conversation ARGS="--model claude-haiku-5-5 --model claude-sonnet-5-5 --repeat 3 --case qd-"
```

モデルごとの正答率とコスト、失敗したケースとその理由が出る。

運用で起きた失敗はケースにする。

1. `make eval-case-conversation <name>` で雛形を作り、何が起きたかと、本来どうすべきだったかを書く。
2. `make eval-conversation ARGS="--case <name> --repeat 3"` で今のプロンプトで落ちることを確かめてから、プロンプトを直す。

## 運用指標

```sh
make metrics                                   # ローカルの D1（make dev）の直近 30 日
make metrics ARGS="--remote --since 2026-11-01 --until 2026-11-30"
make metrics ARGS="--remote --days 7 --json"   # 表の代わりに JSON
```

依頼ごとのコストと、質問カードや判断カードで人の手を借りた回数を集計する。
