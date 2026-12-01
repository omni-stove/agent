# agent

Slack や Teams などのチャットで頼まれた仕事を、そのまま会話で進める agent。

## 開発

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
    K -- "答えない" --> R2["リマインダーが届く"] --> K
    I --> L["子 Issue がすべて閉じると<br/>「実装が終わりました」カード"]
    L --> M["manual Issue の作業があれば済ませて<br/>「完了にする」を押す"]
    M --> N["manual Issue と親 Issue が閉じ、<br/>「依頼が完了しました」"]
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
    U->>A: 完了にする
    A->>G: #45 と #42 を閉じる
    A-->>U: 依頼が完了しました
```

## 開発状況の確認

```mermaid
flowchart TD
    A["repo に紐付いたチャンネルで<br/>@agent 開発状況は？"] --> B["open な PR を、止まっているものから順に<br/>状態つきのカードで返す"]
    B --> C{"コンフリクト / 自動修正で直らず<br/>止まっている PR がある"}
    C -- ある --> D["「#12 の修正をやり直す」ボタン"]
    D -- 押す --> E["fix-request.yml に修正を頼み、<br/>コンフリクトの解消と自動修正を走らせ直す"]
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

## Installation

```sh
make setup
```

`env` skill を実行する。

## 運用指標

```sh
make metrics                                   # ローカルの D1（make dev）の直近 30 日
make metrics ARGS="--remote --since 2026-11-01 --until 2026-11-30"
make metrics ARGS="--remote --days 7 --json"   # 表の代わりに JSON
```

D1 の `llm_usage` と `request_events` から、期間内に始まった依頼ごとのコスト（会話・planner・issue-worker 別）、質問カード・リマインダー・判断カードの件数、replan・retry の回数、完了までの時間を表にし、全体の合計・中央値・replan 率・retry 率・1依頼あたりの平均コストを出す。依頼は親 Issue ごとに数え、子 Issue の worker のコストは親に寄せる。期間の終わりより後の記録は数えないので、その時点でまだ終わっていない依頼は「進行中」になる。
