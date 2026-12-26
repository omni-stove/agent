# agent

Slack・Teams・Discord のチャットで頼まれた仕事を、そのまま会話で進める agent。スレッドで `@agent` に話しかけて使う。

図の六角形（シーケンス図ではノート）は、agent から依頼者に渡り、本人が agent の外で行う作業。

## 使い始める

```mermaid
flowchart TD
    A["@agent に話しかける"] --> B{"repo を使うか"}
    B -- "いいえ" --> C["GitHub との連携なしで使える"]
    B -- "はい" --> D{"GitHub と連携済みか"}
    D -- "まだ" --> E["GitHub の login を聞かれる"]
    E --> F["@agent GitHub は #lt;GitHub の login#gt;<br/>（agent の管理者はメンションで<br/>ほかの人も連携できる）"]
    F --> G["使える"]
    D -- "済み" --> G
    G --> H{"repo に紐付いたチャンネルか"}
    H -- "いいえ" --> I["@agent このチャンネルを<br/>owner/name に紐付けて"]
    I --> J{"agent の管理者か"}
    J -- "はい" --> L["開発の依頼ができる"]
    J -- "いいえ" --> K["agent が管理者にメンションで<br/>紐付けを頼む"]
    K --> M["管理者がそのスレッドで頼むと紐付く"]
    M --> L
    H -- "はい" --> L
```

## リアクションで頼む・受け付けの印

```mermaid
flowchart TD
    A["@agent に話しかける"] --> E["投稿に 👀 が付く"]
    R["Slack の公開チャンネルの投稿に 🤖 を付ける<br/>（agent を使える人だけ）"] --> S{"agent の投稿か、<br/>agent の 👀 か ✅ がもう付いているか"}
    S -- "はい" --> N["何もしない"]
    S -- "いいえ" --> T["付けた人がその投稿の本文と添付で<br/>頼んだものとして、投稿のスレッドで答え、<br/>以後そのスレッドを購読する"]
    T --> E
    E --> F{"返信できたか"}
    F -- "できた" --> G["👀 が ✅ に変わる"]
    F -- "できなかった" --> H["👀 が ❌ に変わる"]
    H -- "🤖 を付け直す" --> T
```

## slash command で頼む

```mermaid
flowchart TD
    A["Slack・Discord のチャンネルで<br/>/plan 通知設定の画面を作り直したい"] --> B["依頼した人と内容がチャンネルに投稿され、<br/>その投稿のスレッドで答える"]
    B --> C["続きはスレッドで話す"]
    D["Discord のスレッドで打つ"] --> E["そのスレッドで答える"]
```

使えるコマンドは、それぞれの項目に書いてある。どれもコマンドだけで送れ、足りない内容は agent が聞く。

## 開発の依頼

`/plan`

```mermaid
flowchart TD
    A["スレッドで @agent に依頼する"] --> B["「計画しています: 親 Issue のリンク」と返る"]
    B --> C{"agent がコードと資料を読み、<br/>決めてほしい点があるか"}
    C -- ある --> D["質問カードが出る"]
    D --> E{"答える"}
    E -- "ボタンを押す" --> F["答えがそろうと計画し直す"]
    E -- "スレッドに言葉で返信" --> F
    E -- "答えない" --> R["24時間後と3日後に<br/>リマインダーが届く"]
    R --> E
    F --> C
    C -- "ない / 全部任せた" --> G["「こう進めます」と計画の要約と<br/>Issue の一覧がスレッドに出る"]
    G --> H["Issue ごとに実装し、PR を作る"]
    H --> I["PR を作った・merge した、をスレッドに知らせる"]
    H --> J{"agent だけでは進められないか"}
    J -- はい --> K["判断カードが出る"]
    K -- "選ぶ・返信する" --> H
    K -- "手元で引き取る" --> O{{"その Issue を手元で実装する"}}
    K -- "答えない" --> R2["リマインダーが届く"] --> K
    H --> P["PR の preview がデプロイされると<br/>URL と変わった画面の<br/>スクリーンショットをスレッドに出す"]
    I --> L["子 Issue がすべて閉じると<br/>「実装が終わりました」カード"]
    L --> M{{"手作業の Issue を済ませる"}}
    M --> M2["「完了にする」を押す"]
    M2 --> N["手作業の Issue と親 Issue が閉じ、<br/>「依頼が完了しました」"]
    M -- "GitHub で手作業の Issue を閉じる" --> N2["親 Issue が閉じ、<br/>カードが「依頼が完了しました」に変わる"]
```

## 似た依頼がほかのスレッドにあるとき

```mermaid
flowchart TD
    A["@agent に依頼する"] --> B{"同じ repo の最近の依頼に<br/>同じ作業・重なる作業があるか"}
    B -- ない --> P["そのまま計画を始める"]
    B -- ある --> C{"その依頼の進み具合"}
    B -- "食い違う" --> X["両方の依頼者で先に<br/>話をつけるよう案内する"]
    C -- 計画中 --> D["その依頼のスレッドで<br/>足すよう案内する"]
    C -- "該当の Issue が未着手" --> E["その Issue に追記するか聞く"]
    C -- "該当の Issue が実装中・PR あり" --> F["merge 後に始める<br/>続きの依頼にするか聞く"]
    C -- "完了 / Issue がすべて閉じた" --> G["済んでいることを示し、足りない点だけを<br/>計画なしで実装するか聞く"]
    C -- 見送り --> H["見送られたことを示し、<br/>それでも進めるか聞く"]
    G -- "実装する" --> W["元の依頼のリンクを添えて実装を始める"]
    E & F & G & H --> P2["別の依頼として進めるなら、<br/>関連する依頼のリンクを添えて<br/>計画を始める"]
```

## 開発状況の確認

`/prs`

```mermaid
flowchart TD
    A["repo に紐付いたチャンネルで<br/>@agent 開発状況は？"] --> B["open な PR を、止まっているものから順に<br/>タイトルのリンクで並べたカードで返す"]
    S["平日の朝 8 時"] --> T["紐付いた各チャンネルに<br/>同じカードを投稿する"]
    T --> C
    S -- "前の営業日の朝から" --> N["期間内に merge された PR の件数と<br/>何が変わったかの要約を紐付いた各チャンネルに投稿する"]
    W["金曜 18 時"] -- "直近 7 日" --> N
    P["依頼スレッドの無い PR が止まった"] --> Q["紐付いたチャンネルに、作者をメンションして<br/>その PR のリンクを投稿する"]
    Q --> D
    B --> C{"コンフリクト / 自動修正で直らず<br/>止まっている PR がある"}
    C -- ある --> D["「修正をやり直す」ボタン"]
    D -- 押す --> E["コンフリクトの解消と自動修正を<br/>走らせ直す"]
    C -- ない --> F["一覧だけ"]
```

## 毎朝の改善提案

`/proposals`

```mermaid
flowchart TD
    S["平日の朝 8 時"] --> X["7 日返事の無い提案を<br/>未判断として閉じる"]
    X --> D["紐付いた各 repo を読んで改善点を探す"]
    D --> C["提案ごとに Issue を立て、<br/>紐付いたチャンネルに [採用] [不採用] のカードを投稿する"]
    C -- 採用 --> P["計画を始める"]
    C -- 不採用 --> R["カードのスレッドで理由を聞く"]
    R --> T["理由を返信する"]
    T --> N["採らなかった案と理由を<br/>repo に記録する PR を出す"]
```

## リリースのデモ動画

```mermaid
flowchart TD
    A["repo でリリースする"] --> W["利用者向けの変更を見せる<br/>動画の下書きを作る"]
    M["会話で「デモ動画を作って」"] --> W
    W --> C["紐付いたチャンネルに<br/>[公開する] [作り直す] [出さない] のカードを投稿する"]
    W -- 見せる変更が無い --> Z["何も出さない"]
    C -- 公開する --> P["公開の URL に置き、<br/>カードのスレッドに URL を出す"]
    C -- 作り直す --> R["カードのスレッドで直したいところを聞く"]
    R --> T["返信する"]
    T --> N["新しい下書きのカードを同じスレッドに出し、<br/>前の下書きを消す"]
    N --> C
    C -- 出さない --> D["下書きを消す"]
```

## 頼んだことを直す・やり直す

```mermaid
flowchart TD
    A["@agent この方針で計画し直して /<br/>#43 の前提が違う / #120 のボタンを右寄せにして"] --> B{"指した Issue・PR<br/>（指さなければこのスレッドの依頼）の今"}
    B -- "開いている PR がある" --> C{"自動修正で止まった<br/>判断カードがあるか"}
    C -- ある --> D["その判断カードへの答えとして記録し、<br/>修正をやり直す"]
    C -- ない --> E["指示どおりに PR を直す"]
    B -- "まだ起票前 / 子 Issue が手作業だけ" --> F["指示を添えて計画し直す"]
    B -- "実装を始めていない子 Issue" --> G["Issue の本文に訂正を追記する"]
    B -- "実装を始めた子 Issue" --> H["指示を添えて実装をやり直す"]
    B -- "当てはまる子 Issue が複数" --> I["どの Issue かを聞く"]
    B -- "今は直せない" --> J["理由を返す"]
```

## repo への質問

`/ask`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as repo

    U->>A: @agent リマインダーを取り消せるのは誰？コードではどうなってる？ /<br/>国内でのデータ処理が必須という要件に対応できる？
    A-->>U: 「調べています」
    A->>W: コードを読む
    W-->>A: 根拠になる箇所
    A-->>U: 答えと根拠の行へのリンク
```

## agent の使い方への質問

`/guide`

```mermaid
flowchart TD
    A["@agent に聞く"] --> B{"聞いたこと"}
    B -- "何ができる？" --> C["できることの一覧と<br/>今の設定が出る"]
    B -- "リマインダーについて詳しく /<br/>議事録は何時間の会議まで読める？" --> D["その機能の仕様を答える"]
```

## ドキュメントの作成

```mermaid
flowchart TD
    A["スレッドに内容を書き、@agent に作成か追記を頼む"] --> B{"頼んだこと"}
    B -- "Notion に作る" --> C["リンクを渡した Notion のページか<br/>データベースの下にページを作る"]
    B -- "Google に作る" --> D["依頼者の Google Drive に<br/>ファイルを作る"]
    B -- "既存の文書に追記する" --> F["リンクを渡した Notion のページか<br/>Google ドキュメントの末尾に足す"]
    B -- "既存の表に行を足す" --> G["リンクを渡した Google スプレッドシートの<br/>見出しに合わせて行を足す"]
    G --> H["足した行とリンクがスレッドに返る"]
    C --> E["先頭に出所の行を入れ、<br/>ページ・ファイルのリンクがスレッドに返る"]
    D --> E
    F --> E
```

## 社内ページ

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant P as 社内ページ

    U->>A: @agent この比較を表のページにして
    A->>P: スレッドの内容からページを作る
    A-->>U: 社内の人がリンクで開けるページの URL
    U->>A: @agent さっきのページに料金の列を足して / このページを取り下げて
    A-->>U: 同じ URL で書き直す / 取り下げる（作った人と管理者だけ）
```

## 設定

`/config`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent

    alt Slack で /config だけを送る
        A-->>U: 設定の画面（自分のタイムゾーン。管理者にはチャンネルのツール、<br/>ルート管理者にはゲストの可否も出る）
        U->>A: 変えて保存する
    else スレッドで頼む
        U->>A: @agent 私のタイムゾーンをニューヨークにして
    end
    A-->>U: 変えた設定
    Note over A: タイムゾーンは日時の解釈・リマインダー・予定・空き時間に使う（初めは日本時間）。<br/>設定済みのリマインダー、チャンネルへの定期の投稿、日本の祝日の扱いは変わらない
```

## チャンネルの覚え書き

`/note`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent

    U->>A: @agent このチャンネルでは要約を箇条書き 3 つにして。覚えて
    A-->>U: 覚え書きの番号と内容
    Note over A: 頼まれたときだけ残す
    U->>A: （同じチャンネルの別のスレッドで）@agent このスレッドを要約して
    A-->>U: 覚え書きに沿って箇条書き 3 つで答える
    U->>A: @agent 覚えていることは？ / 1 番を忘れて
    A-->>U: 覚え書きの一覧 / 消しました
```

## 外のプログラムから頼む（API）

```sh
curl -X POST https://<agent の Worker>/api/turns \
  -H "Authorization: Bearer agt_…" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"prompt": "今日の障害の件数を調べて"}'
```

```mermaid
sequenceDiagram
    actor M as 管理者
    participant A as agent
    participant C as チャンネル
    participant X as 外のプログラム

    M->>A: @agent API のトークンを作って（公開チャンネルで）
    A-->>M: トークンと使い方（本人にだけ見える）
    X->>A: トークンを添えて依頼を送る
    A->>C: トークンの名前と依頼を投稿する
    A-->>X: 投稿のリンク（同じ Idempotency-Key の依頼は 1 回だけ受け付ける）
    A->>A: 発行した人として調べる（Web とページを読むだけ）
    A->>C: 投稿のスレッドに答えを返信する
    M->>A: @agent API トークンの一覧 / 監視 bot のトークンを取り消して
    A-->>M: 一覧 / 取り消しました
```

## チャンネルの作成

```mermaid
flowchart TD
    A["@agent #test-new を作って"] --> B{"同じ名前の公開チャンネル"}
    B -- "ある" --> C["そのチャンネルのリンクを返す"]
    B -- "無い" --> D["公開チャンネルを作る<br/>（Teams ではできない）"]
    D --> E["チャンネルのリンクを返す"]
```

## 資料への質問

```mermaid
flowchart TD
    A["@agent このドキュメントの要点は？ + 資料のリンク"] --> B{"このスレッドの依頼"}
    B -- "無い / 起票済み / 取り消し済み" --> C["頼んだ人の権限で読み、<br/>中身に沿って答える"]
    B -- "計画中・回答待ち" --> D["依頼の資料として足し、<br/>次の計画で読む"]
```

## スレッドの要約・議事録

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant C as Slack / Discord / Teams

    U->>A: @agent このスレッド要約して / この会議の議事録にして
    alt Slack・Discord のスレッド
        A->>C: このスレッドの投稿を読む（agent 宛てでない投稿も）
        C-->>A: 投稿
    else Teams の会議チャット
        A->>C: この会議の文字起こしを読む
        C-->>A: 話者ごとの発言
    end
    A-->>U: 要約・決まったこと・担当つきの TODO
    opt Notion や Google ドキュメントへの書き出しも頼む
        A-->>U: 「ドキュメントの作成」でページ・ファイルを作り、リンクを返す
    end
```

### Google Meet の議事録

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google

    U->>A: @agent さっきの定例を議事録にして
    A->>G: 依頼者のカレンダーからその予定を読む
    G-->>A: 予定と、Meet が添付した文字起こしのリンク
    A->>G: 依頼者の権限で文字起こしを読む
    G-->>A: 文字起こし
    A-->>U: 要約・決まったこと・担当つきの TODO
```

## 経費の申請

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant F as freee

    U->>A: @agent これを経費に + 領収書の画像
    opt freee と連携していない
        A-->>U: 先に「freee と連携して」と頼むよう返す
        U->>A: @agent freee と連携して
        A-->>U: 連携のリンク（本人にだけ見える）
        Note over U: freee にログインして連携を許可する
    end
    opt 日付・金額が投稿にも領収書にも無い
        A-->>U: 足りないものを聞く
        U->>A: 答える
    end
    A->>F: 領収書を添えて経費申請の下書きを作る
    A-->>U: 下書きを作ったことと申請番号
    Note over U,F: freee で中身を確かめて申請する
```

## 店探し

`/shop`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant H as ホットペッパーグルメ

    U->>A: @agent 新宿で個室のある焼き鳥屋を探して
    A->>H: 地名・ジャンル・条件で店を調べる
    H-->>A: 合う店
    A-->>U: 店名・ジャンル・予算・アクセスと店のページのリンク + ホットペッパーのクレジット表記
    U->>A: @agent 2 つ目の店を金曜19時に2人で予約して
    A->>A: Web 検索でその店の TableCheck のページを探す
    alt 見つかった
        A-->>U: 空いている枠（→ 店の予約）
    else 見つからない
        A-->>U: 予約ページのリンクを送るよう返す
    end
```

## 店の予約

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant E as TableCheck
    participant G as メール / Calendar

    U->>A: @agent この店を 12/24 19時台に2人で予約して + 予約ページのリンク
    A->>E: 空きを調べる
    E-->>A: 19:00 / 19:30 / 20:00
    A-->>U: 空いている枠
    U->>A: 19:30 で。名前と電話番号
    A->>E: 予約内容を入力する
    E-->>A: 入力済みの画面
    A-->>U: 承認カード
    alt 依頼者が「予約する」を押す
        A->>E: 確定する
        alt 確定した
            E-->>A: 予約番号
            alt メールボックスと Google カレンダーを連携している
                A->>G: 連携したメールボックスで確認メールを照合し、予定を入れる
                A-->>U: カードを「予約しました」に書き換え、予約番号とカレンダーのリンクを報告
            else 無い
                A-->>U: 予約番号と、メールボックスや Google との連携の案内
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
    else CAPTCHA・事前決済・ログインが要る
        E-->>A: 引き継ぎ
        A-->>U: 理由と、人数・日時を入れた予約ページのリンク
        Note over U: 予約ページで続きを入力して予約する
    end
    U->>A: やっぱりキャンセルして
    A->>E: 予約を取り消す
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
    A-->>U: 宿・プラン・食事・合計料金と予約ページのリンク + 楽天のクレジット表記
    Note over U,R: リンクから楽天トラベルで予約する
```

## 日程調整

`/meet`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google Calendar

    U->>A: @agent 来週 @bob と1時間取りたい / 来週 @bob と30分、議事録も用意して
    A->>G: 依頼者と参加者の空き時間を読む
    G-->>A: 予定の入っている時間
    A-->>U: 平日 10:00〜19:00 で全員が空いている候補のカード
    Note over A,U: Google と連携していない参加者は、空きを確かめられなかった人としてカードに出す
    alt 依頼者が候補を押す
        A->>G: その時間が空いているか読み直す
        alt 空いている
            opt 議事録を頼んでいた
                A->>G: 依頼者の Google ドライブに議事録のドキュメントを作る
            end
            A->>G: 依頼者のカレンダーに Google Meet つきの予定を入れ、参加者を招待する
            A-->>U: カードを「予定を入れました」に書き換え、予定・Meet・議事録のリンク
        else 埋まっていた
            A-->>U: その候補を外したカードに書き換える
        end
    else 「やめる」を押す
        A-->>U: カードを取りやめに書き換える
    end
```

## 予定の管理

`/cal`

### 予定の確認

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google Calendar

    U->>A: @agent 明日の予定は？ / 今週の予定を教えて / 今週のチームカレンダーの予定は？
    alt Google と連携している
        A->>G: 依頼者のカレンダーの、その期間の予定を読む
        G-->>A: 予定
        A-->>U: 予定を時間順に答える
    else 無い
        A-->>U: Google との連携の案内
    end
```

### ほかのカレンダー

```mermaid
flowchart TD
    A["@agent 今週の予定は？"] --> B{"カレンダーの一覧を<br/>読める許可があるか"}
    B -- "ある" --> C["Google カレンダーで表示している<br/>カレンダーを<br/>すべて読み、カレンダー名を添えて答える"]
    B -- "ない" --> D["メインのカレンダーだけを読み、<br/>連携し直せばほかのカレンダーも<br/>読めると添える"]
    C --> E["「チームカレンダーの予定」のように<br/>名前を言えば、そのカレンダーだけ読む"]
```

### 予定の追加・変更・削除・出欠

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google Calendar

    U->>A: @agent 金曜15時に歯医者を入れて / 明日の定例を30分後ろに / それを消して / その招待は欠席で
    opt 変更・削除・出欠
        A->>G: 予定を読んで、どの予定かを確かめる
        G-->>A: 予定の内容
    end
    alt 入れられる
        A-->>U: 確認のカード［実行する］［やめる］
        alt 依頼者が「実行する」を押す
            A->>G: 予定を入れる・変える・消す・出欠を返す
            A-->>U: カードを「追加しました」などに書き換え、予定のリンク
        else 「やめる」を押す
            A-->>U: カードをやめたと書き換える
        end
    else 自分が主催していない予定の変更・削除
        A-->>U: 変えられないと伝え、欠席の返事なら送れると案内する
    end
```

### 朝の予定まとめ

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google Calendar / Tasks

    U->>A: @agent 毎朝予定を教えて / 毎朝8時に予定をまとめて
    A-->>U: 朝の予定まとめの番号と、次に知らせる日時
    Note over A: 平日の時刻になる
    A->>G: 頼んだ人のその日の予定と、期限が今日までの ToDo を読む
    A-->>U: メンションつきで、その日の予定と ToDo
```

### 会議の準備メモ

```mermaid
sequenceDiagram
    actor U as 依頼者
    actor O as ほかの人
    participant A as agent
    participant G as Google Calendar / Drive / Tasks

    U->>A: @agent 毎朝予定を準備メモ付きで教えて（Slack だけ）
    A-->>U: 朝の予定まとめの番号と、準備メモのボタンを付けること
    Note over A: 平日の時刻になる
    A-->>U: 今までと同じ、その日の予定と ToDo
    A->>G: 同じ繰り返し予定の前回の議事録・文字起こしと、完了した ToDo を頼んだ人の権限で読む
    A->>A: 前回の決定事項と残りの TODO をまとめ、スレッドには出さずに残す
    A-->>U: 前回の記録がある会議ごとの［準備メモ］ボタン（議事録の中身は出さない）
    alt 頼んだ本人が押す
        A-->>U: 本人にだけ見える形で、決定事項・担当つきの TODO・元の文書のリンク
    else ほかの人が押す
        A-->>O: 本人にだけ見える形で、頼んだ本人しか見られないこと（中身は出さない）
    end
```

### ToDo

`/todo`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant T as Google Tasks

    U->>A: @agent 牛乳を買うを明日の ToDo に / 残ってる ToDo は？ / 請求書の ToDo を完了にして
    alt Google と連携している
        A->>T: 頼まれた操作をする
        A-->>U: 結果を1行で知らせる
    else 無い
        A-->>U: Google との連携のやり直しの案内
    end
```

## リマインダー

`/reminder`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent

    U->>A: @agent 2分後に請求書を送るって言って / 毎週金曜17時に週報を促して
    A-->>U: リマインダーの番号と、次に知らせる日時
    Note over A: 時刻になる
    A-->>U: 知らせる相手へのメンションつきで知らせる
    U->>A: @agent リマインダー一覧
    A-->>U: 番号・内容・次の日時
    U->>A: @agent 3番を取り消して
    A-->>U: 取り消しました
```

### 決まった時刻の調べもの

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent

    U->>A: @agent 3 分後に、東京の今日の天気を調べて雨なら知らせて /<br/>毎時0分に〇〇の最新版を調べて、前と変わっていたら知らせて
    A-->>U: リマインダーの番号と、次に調べる日時
    Note over A: 時刻になる
    A->>A: 頼んだ人の権限で調べる（読むだけ）。前の回の結果と比べる
    alt 条件に合う・前と変わった
        A-->>U: 調べた結果を知らせる
    else 条件に合わない・変わっていない
        Note over A: 何も投稿しない
    end
    Note over A: チャンネルでリマインダーを止めると、調べものも止まる
```

### 週報の下書き

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant S as Google / GitHub / Slack

    U->>A: @agent 毎週、週報の下書きを出して / #dev と #sales の投稿も入れて
    A-->>U: 週報の下書きの番号と、次に出す日時（言われなければ金曜 17:00、祝日も出す）
    Note over A: 頼んだ人にだけ出す。誰にも自動では登録しない
    Note over A: 時刻になる
    A->>S: その前の 1 週間の、頼んだ人の予定・完了した ToDo・merge された PR・チャンネルでの本人の投稿を読む
    alt 材料がある
        A-->>U: 本人へのメンションつきで、やったこと・決まったこと・来週の予定の下書き（項目に元のリンク）
        U->>A: 返信で直してほしいところを伝える
        A-->>U: 直した下書き
    else 材料が無い
        A-->>U: 材料が無かったので下書きを作らなかったこと
    end
    Note over A: 「毎週金曜に週報を促して」は文を届けるリマインダーのまま。取り消すと出なくなる
```

### 別のチャンネルに届ける

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant C as 別の公開チャンネル
    actor P as そのチャンネルの人

    U->>A: @agent この結論を #dev に共有して / #infra の人に〇〇してよいか聞いて
    A->>C: 結論や質問を、頼んだ人と元スレッドのリンクつきで agent の名前ですぐ投稿する
    A-->>U: 届けた投稿のリンク
    P->>C: 届いた投稿のスレッドに返信する
    A-->>U: 頼んだ人へのメンションと、返信のリンク（最初の返信だけ）
```

## 担当へのリマインダー

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant C as Slack / Discord

    U->>A: @agent 議事録にして
    A-->>U: 要約・決まったこと・担当つきの TODO
    U->>A: @agent TODO を担当に金曜に知らせて
    opt 担当の決まっていない TODO がある
        A-->>U: 誰の担当か聞く
        U->>A: @carol です
    end
    A-->>U: 担当ごとのリマインダーの番号と、知らせる日時
    Note over A: 金曜になる
    A->>C: 担当ごとに、その人へのメンションつきで、その人の TODO を知らせる
```

## 質問と回答集め

Slack だけで使える。ユーザーグループ・人・公開チャンネルにいる人に 1 つの質問をして、回答を集計する。宛先はメンションにせず名前で書いてよい。

```mermaid
sequenceDiagram
    actor U as 聞く側
    participant A as agent
    participant C as 投稿先の公開チャンネル
    actor P as 答える側

    U->>A: @agent デザインチームに金曜までに、新しいロゴは A と B のどちらがいいか聞いて
    opt 名前に当たる人やグループが複数ある
        A-->>U: 候補を名前だけで挙げて、どれか聞く（誰にも通知しない）
    end
    A-->>U: 宛先・対象者の数・質問・締め切りの確認カード［送る］［やめる］
    U->>A: carol は外して / 開発チームに変えて / 集計だけで
    A-->>U: 確認カードを差し替える
    U->>A: ［送る］を押す（聞く側だけが送れる）
    A->>C: 答える側へのメンションつきの質問カード［回答する］
    P->>C: ［回答する］を押して答える（agent を使ったことがなくてよい）
    A->>C: 質問カードの「何人中何人が回答」を書き換える
    Note over A,C: 締め切りの前日の夕方（近ければその間）、答えていない人にだけ質問カードのスレッドで催促する
    alt 全員が答えた / 締め切りになった / 聞く側が「締め切って」と頼んだ
        A-->>U: 元のスレッドに、聞く側へのメンションつきの集計（「集計だけで」なら誰が何と答えたかは出さない）
    end
    U->>A: 回答状況は？ / 佐藤さんを外して / 鈴木さんも加えて
    A-->>U: 答えた人と答えていない人 / 外す / 加える人の確認カード［加える］
```

## 手順のチェックリスト

Slack だけで使える。人がワークスペースやチャンネルに参加したとき、または毎月などの決まった時に、担当と期限つきの手順を出して、全部終わるまで追う。管理者はチャンネルごとに止められ、止めたチャンネルでは始めも催促もしない

```mermaid
sequenceDiagram
    actor M as 管理者
    participant A as agent
    participant S as Slack
    participant C as 手順を出す公開チャンネル
    actor N as 参加した人
    actor P as 担当

    M->>A: @agent 新しい人が入ったら #onboarding で、GitHub の登録と Google の連携を当日中、佐藤さんの PC の用意を 2 営業日以内に進めて
    opt 名前に当たる人やチャンネルが複数ある
        A-->>M: 候補を名前だけで挙げて、どれか聞く（誰にも通知しない）
    end
    A-->>M: きっかけ・チャンネル・手順・担当・期限の確認カード［登録する］［やめる］
    M->>A: ［登録する］を押す（管理者だけが押せる）
    S->>A: ワークスペースかチャンネルへの参加（同じイベントの再送では 1 度しか始めない）
    Note over A: 毎月などの決まった時は、5 分おきの巡回で始める
    A->>S: 参加した人を手順のチャンネルに招く
    A->>C: 手順・担当・期限のカード（ボタンで終える手順には完了のボタン）
    alt 担当がボタンで終える手順
        P->>C: 完了のボタンを押す（担当か管理者だけ。agent を使ったことがなくてよい）
    else GitHub・Google の連携や、チャンネルへの参加で終わる手順
        N->>A: GitHub を登録する / Google と連携する / チャンネルに入る
        Note over A: 巡回を待たずに完了にする
    end
    A->>C: カードの進み具合を書き換える
    Note over A,C: 期限の日から、終わっていない担当に毎営業日 10 時以降に 1 回、カードのスレッドで知らせる
    A->>C: すべて終わったら、カードのスレッドで知らせる
    M->>A: 入社の手順はどこまで進んだ？ / 手順 3 を鈴木さんに替えて / この手順はやめて
```

## 社内承認

Slack の公開チャンネルだけで使える。社内の 1 人に可否を決めてもらい、管理者が登録した Google ドライブのフォルダと過去の承認から判断材料を集めて添える。材料を探すのは登録したフォルダとその下だけで、見つかった文書の題名・リンク・抜粋はそのチャンネルに出るので、人事や給与のことは頼めない。agent は可否の意見を言わない。複数の人の答えを集めるなら「質問と回答集め」、伝える・聞くだけなら別のチャンネルへの投稿を使う。管理者はチャンネルごとに止められ、止めたチャンネルでは送らず、材料集めも催促もしない

```mermaid
sequenceDiagram
    actor M as 管理者
    actor U as 頼む人
    participant A as agent
    participant D as Google ドライブ
    actor P as 承認者

    M->>A: @agent このフォルダを承認の材料に登録して https://drive.google.com/drive/folders/…
    A-->>M: 登録したフォルダ（文書の抜粋が公開チャンネルに出ることも伝える）
    U->>A: @agent 佐藤さんに、ACME の見積もりでサーバーの発注 150 万円の承認をもらって。金曜まで
    opt 名前に当たる人が複数ある
        A-->>U: 候補を名前だけで挙げて、どれか聞く（誰にも通知しない）
    end
    A->>D: 頼む人の Google の連携で、登録したフォルダの中だけを探す
    Note over A: 似た過去の案件・当てはまる規程・金額や相手先や条件の違いを、<br/>文書にそのまま書かれている抜粋だけで集める。止まったら 5 分おきの巡回が続きから集める
    A-->>U: 件名・内容・条件・判断材料（見つからなかったものは理由）の確認カード［送る］［やめる］
    U->>A: 金額を 100 万円に直して
    A-->>U: 材料を集め直して、確認カードを出し直す
    U->>A: ［送る］を押す（頼む人だけが送れる）
    A-->>P: 承認者へのメンションつきの依頼カード［承認］［差し戻し］
    Note over A,P: 決まるまで、毎営業日 10 時以降に 1 回スレッドで催促し、3 回で頼む人に知らせる
    P->>A: ［承認］か［差し戻し］を押して、理由を書いて決める（承認者だけ。差し戻しは理由が必須。agent を使ったことがなくてよい）
    A-->>U: 頼む人へのメンションつきで、結果と理由
    U->>A: 承認はどうなった？ / 取り下げて
```

## メールの返信の下書き

`/mail`

### メールボックスの連携

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as 連携のページ

    U->>A: @agent Outlook と連携して / IMAP のメールと連携して
    A-->>U: 本人にだけ見えるリンク（10 分・1 度だけ使える）
    alt Gmail
        U->>W: Google の同意画面で、メールを読む・下書きを作る許可を出す
    else Outlook
        U->>W: Microsoft の同意画面で、メールの読み書きを許可する
    else IMAP
        U->>W: 接続先とパスワードを入れる
    end
    W-->>U: どのチャットのアカウントに、どのメールボックスを連携したか
    U->>A: @agent Outlook の連携を解除して
    A-->>U: 保存していたトークンやパスワードを消した（Gmail は Google の連携ごと解除する案内）
```

### 返す内容を伝えて下書きにする

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as 連携したメールボックス

    U->>A: @agent 田中さんからのメールに、来週で大丈夫ですと返信を下書きして
    alt メールボックスを 1 つも連携していない
        A-->>U: 連携の頼み方の案内
    else 連携している
        opt 2 つ以上連携していて、どれか言っていない
            A-->>U: どのメールボックスを使うか聞く
            U->>A: Outlook で
        end
        A->>G: 頼まれた手がかりからメールを探す
        G-->>A: メール
        opt 当てはまりそうなメールが複数ある
            A-->>U: 件名を並べて、どれか聞く
            U->>A: 2つ目の
        end
        A->>G: そのメールのスレッドに、差出人宛ての返信を下書きとして保存する
        A-->>U: 下書きの場所とリンク
        Note over U,G: メールボックスで下書きを確かめて送る
    end
```

### repo を調べて返信を考える

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as 連携したメールボックス
    participant R as repo
    participant P as 機密用の非公開チャンネル

    U->>A: @agent 〇〇からの質問に返信を考えて
    A->>G: メールを探す
    alt GitHub とメールボックスを連携している
        A-->>U: 返信の下書きを用意します
        A->>G: スレッド全体を読み直す
        A->>A: 返信が要るか・製品への質問か・機密かを仕分ける
        alt 機密か、判断に迷う
            A-->>U: メールボックスで直接返信してください
            A->>P: 頼んだ人へのメンション・要約・メールのリンク
        else 製品への質問
            A->>R: 顧客の名前や連絡先を伏せて質問する
            R-->>A: 調査の答え（答えはスレッドに出る）
            A->>A: 答えから返信を書く
            A->>G: 元のスレッドに返信を下書きとして保存する
            A-->>U: 下書きのリンクと、送る前に確かめること
        else それ以外
            A->>G: スレッドだけから返信を書いて下書きに保存する
            A-->>U: 下書きのリンクと、送る前に確かめること
        end
        Note over U,G: メールボックスで下書きを確かめて送る
    else 連携していない
        A-->>U: 連携の案内
    end
```

### 届いたメールの見張り

```mermaid
sequenceDiagram
    actor M as 管理者
    actor U as 登録した人
    participant A as agent
    participant G as 登録した人のメールボックス
    participant C as 登録したチャンネル
    participant R as repo
    participant P as 機密用の非公開チャンネル

    M->>A: @agent 機密のメールは #mail-private に出して
    A-->>M: 非公開で、agent が入っていて、社外と共有していないことを確かめて設定する
    U->>A: @agent support@ 宛てのメールが来たら返信を用意して（repo を紐付けた Slack の公開チャンネルで）
    opt メールボックスを 2 つ以上連携していて、どれか言っていない
        A-->>U: どのメールボックスを見張るか聞く
        U->>A: Outlook で
    end
    A->>G: 条件に合う直近 7 日のメールを数える
    A-->>U: 見張りの番号と、直近 7 日に合ったメールの数（件名と要約がチャンネルの全員に見えること）
    loop 5 分おき
        A->>G: 前回から後に届いた、条件に合うメールだけを探す
        A->>A: 1 通ずつ仕分ける
        alt 機密か、判断に迷う
            A->>P: 登録した人へのメンション・要約・メールのリンク
        else 返信が要らない
            Note over A: 平日の朝 8 時に件名をまとめて C に出す
        else 返信が要る
            A->>C: 件名・要約・メールのリンク
            opt 製品への質問
                A->>R: 顧客の名前や連絡先を伏せて質問する
                R-->>C: 調査の答え
            end
            A->>G: 元のスレッドに返信を下書きとして保存する
            A->>C: 下書きのリンクと、送る前に確かめること
        end
    end
    Note over A: メールボックスの連携が切れると一度だけ知らせ、読めるようになるとまた見張る。<br/>チャンネルでメールの機能を止めると見張りも止まる
    U->>A: @agent メールの見張りの一覧 / 2 番の見張りを止めて
```

## 投稿の検索

`/find`（Discord のみ）

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant C as Slack / Discord

    U->>A: @agent 先月のリリースの話どこだっけ
    A->>C: キーワードと期間で検索する
    C-->>A: 見つかった投稿
    A-->>U: 答えと投稿のリンク
```

## 休み明けのキャッチアップ

Slack の公開チャンネルだけ。1 回に 5 チャンネル・31 日まで。管理者はチャンネルごとに止められる

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant S as Slack

    U->>A: @agent 先週休んでた。#dev と #sales で決まったことと、自分宛てで返していないものを教えて
    opt 期間を言っていない
        A-->>U: いつからいつまでか聞く
        U->>A: 期間
    end
    Note over A: チャンネルを言われなければ、このスレッドのチャンネルを読む
    A->>S: 期間の投稿とスレッドの返信を読む（期間より前に始まったスレッドの新しい返信も）
    S-->>A: 投稿と、読めなかったチャンネル（非公開・社外と共有・agent が入っていない）
    Note over A: 自分へのメンションのうち、その後に返信もリアクションもしていないものを選ぶ
    A-->>U: 決まったこと → 自分宛てで返していないもの → 知っておくとよいこと（項目ごとに投稿のリンク）
```

## Web 検索

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as Web

    U->>A: @agent 〇〇の最新版はいつ出た？ / この記事を要約して（URL） / この新製品の X での評判は？
    A->>W: 調べる・ページを読む
    W-->>A: 検索結果・ページの本文
    A-->>U: 答えと出典のリンク
```

### 裏での調べもの

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as Web / X

    U->>A: @agent A・B・C の 3 社の料金と評判を調べて比べて
    A-->>U: 調べることの一覧と「まとめは 30 分以内に届けます」
    loop 質問ごと
        A->>W: その場の検索より多く調べる
        W-->>A: 答えと出典
    end
    A-->>U: 依頼者へのメンションつきで、まとめと出典のリンクを 1 回だけ投稿する
```

## 画像の生成

`/imagen`・`/imagen-template`

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant S as 画像生成サービス

    opt よく使うプロンプトを全チャンネル共有のテンプレートに残す
        U->>A: @agent このプロンプトを「バナー」のテンプレートにして
    end
    opt テンプレートを見る・直す・消す（Slack のみ）
        U->>A: /imagen-template
        A-->>U: テンプレートの一覧と、編集・削除するものを選ぶ画面（削除は確認してから消す）
    end
    U->>A: @agent 銀髪の騎士のキャラクター画像をちょうだい
    opt 描くのに要ることが足りない
        A-->>U: 「画像の詳細を入力」ボタン
        opt 使いたいテンプレートがまだ無い（Slack のみ）
            U->>A: 「テンプレートを登録」から残す
        end
        U->>A: テンプレートを選び、何を描くかを入力する
        opt プロンプトを見てから描く（Slack のみ）
            U->>A: 「プロンプトを作る」
            A-->>U: 同じ画面に、テンプレートの空欄を埋めたプロンプトを出す
        end
        U->>A: 必要なら直して送信する
    end
    A->>S: 画像を頼む
    S-->>A: 画像
    A-->>U: 画像をスレッドに貼る
```

## セットアップ

```sh
make setup
```

続けて `env` skill を実行する。

## 手元で動かす

```sh
make dev          # agent
make dev-errand   # 予約を試すときに並べて起動する
make dev-pages ARGS="--var ACCESS_DEV_BYPASS:true"   # 社内ページを見る
```

ほかのコマンドは `mise tasks` で一覧できる。

## eval

本物のモデルを固定のケースで動かし、振る舞いを採点する。API の料金がかかるので `make test` には入れず、手で回す。外への書き込みは起きない。

```sh
make eval-conversation ARGS="--model claude-haiku-5-5 --model claude-sonnet-5-5 --repeat 3 --case qd-"
```

モデルごとの正答率とコスト、失敗したケースとその理由が出る。

運用で起きた失敗はケースにする。

1. `make eval-case-conversation <name> <aspect>` で雛形を作り、何が起きたかと、本来どうすべきだったかを書く。aspect はそのケースで見る観点で、省くと eval が動かない。
2. `make eval-conversation ARGS="--case <name> --repeat 3"` で今のプロンプトで落ちることを確かめてから、プロンプトを直す。

## 運用指標

```sh
make metrics                                   # 手元（make dev）の直近 30 日
make metrics ARGS="--remote --since 2026-11-01 --until 2026-11-30"
make metrics ARGS="--remote --days 7 --json"   # 表の代わりに JSON
```

依頼ごとのコストと所要時間、人の手を借りた回数を集計する。
