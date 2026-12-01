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
    D -- 押す --> E["PR に空のコミットを積み、CI と<br/>自動修正（コンフリクトの解消を含む）を走らせ直す"]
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
            A->>G: 確認メールを照合し、予定を入れる（権限が無ければ飛ばす）
            A-->>U: カードを「予約しました」に書き換え、予約番号とカレンダーのリンクを報告
        else 確認コードが要る
            E-->>A: SMS かメールにコードを送った
            A-->>U: 「届いたコードをスレッドに返信してください」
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
    end
    U->>A: やっぱりキャンセルして
    A->>E: 予約サイトで取り消す
    A->>G: 予定を消す
    A-->>U: 取り消しました
```

予約サイトの操作は `apps/errand` の Worker が受け持ち、agent は Service Binding（`ERRAND`）越しに呼ぶ。手元では `make dev` と `make dev-errand` を並べて起動する。確認メールの照合と予定の登録には、Google の連携に `gmail.readonly` と `calendar.events` が要る。無い人の予約はその2つを飛ばし、「Google と連携して」と頼み直すよう伝える。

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
