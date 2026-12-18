# agent

Slack・Teams・Discord のチャットで頼まれた仕事を、そのまま会話で進める agent。スレッドで `@agent` に話しかけて使う。

図の六角形（シーケンス図ではノート）は、agent から依頼者に渡り、本人が agent の外で行う作業。

## 使い始める

```mermaid
flowchart TD
    A["@agent に話しかける"] --> B{"使う機能"}
    B -- "会話・Web 検索・裏での調べもの・資料への質問・<br/>店探し・予約・宿探し・ドキュメントの作成と追記・<br/>社内ページ・チャンネルの覚え書き・チャンネルの作成・<br/>別チャンネルへの共有・Google や freee との連携・<br/>Gmail でのメールの返信の下書き" --> C["GitHub との連携なしで使える"]
    B -- "開発の依頼・repo への質問・<br/>repo を調べたメールの返信・メールの見張り・<br/>Outlook や IMAP のメールボックスの連携・<br/>チャンネルの紐付け" --> D{"GitHub と連携済みか"}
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
    R["Slack の公開チャンネルの投稿に 🤖 を付ける<br/>（agent を使える人だけ。非公開チャンネル・DM・<br/>Teams・Discord では起動しない）"] --> S{"agent の投稿か、<br/>agent の 👀 か ✅ がもう付いているか"}
    S -- "はい" --> N["何もしない<br/>（もう 1 人が 🤖 を付けても答えは増えない）"]
    S -- "いいえ" --> T["付けた人がその投稿の本文と添付で<br/>頼んだものとして、投稿のスレッドで答え、<br/>以後そのスレッドを購読する"]
    T --> E
    E --> F{"返信できたか"}
    F -- "できた" --> G["👀 が ✅ に変わる<br/>（返信まで済んだ印。計画や実装が<br/>終わった印ではない）"]
    F -- "できなかった" --> H["👀 が ❌ に変わる"]
    H -- "🤖 を付け直す" --> T
```

## 開発の依頼

```mermaid
flowchart TD
    A["スレッドで @agent に依頼する"] --> B["「計画しています: 親 Issue のリンク」と返る"]
    B --> C{"agent がコードと資料を読み、<br/>決めてほしい点があるか"}
    C -- ある --> D["質問カードが出る<br/>選択肢のボタン / 任せる / 残りは全部任せる"]
    D --> E{"答える"}
    E -- "ボタンを押す" --> F["答えがそろうと計画し直す"]
    E -- "スレッドに言葉で返信" --> F
    E -- "答えない" --> R["24時間後と3日後に<br/>リマインダーが届く"]
    R --> E
    F --> C
    C -- "ない / 全部任せた" --> G["「こう進めます」と計画の要約と<br/>Issue の一覧がスレッドに出る"]
    G --> H["Issue ごとに実装し、PR を作る"]
    H --> I["PR を作った・merge した、をスレッドに知らせる"]
    H --> J{"agent が判断に迷った /<br/>何も変更せずに終わった /<br/>CI の自動修正やコンフリクトの解消で直らなかった /<br/>ほかの PR の merge でコンフリクトした"}
    J --> K["判断カードが出る<br/>選択肢 / 任せる / 再試行する / Issue を閉じる /<br/>修正をやり直す / 手元で引き取る<br/>（出るボタンはきっかけで変わる）"]
    K -- "選ぶ・返信する" --> H
    K -- "手元で引き取る" --> O{{"その Issue を手元で実装する"}}
    K -- "答えない" --> R2["リマインダーが届く"] --> K
    H --> P["PR の preview がデプロイされると<br/>URL と変わった画面の<br/>スクリーンショットをスレッドに出す"]
    I --> L["子 Issue がすべて閉じると<br/>「実装が終わりました」カード<br/>（Sentry を紐付けていれば<br/>merge 前後のエラー数を添える）"]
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
    E & F & G & H -- "別の依頼として進める" --> P2["関連する依頼のリンクを添えて<br/>計画を始める"]
```

## 開発状況の確認

```mermaid
flowchart TD
    A["repo に紐付いたチャンネルで<br/>@agent 開発状況は？"] --> B["open な PR を、止まっているものから順に<br/>タイトルのリンクで並べたカードで返す"]
    S["平日の朝 8 時（JST、祝日を除く）"] --> T["紐付いた各チャンネルに<br/>同じカードを投稿する<br/>（open な PR が無ければ出さない）"]
    T --> C
    S -- "前の営業日の朝から" --> N["期間内に merge された PR の件数と<br/>何が変わったかの要約を紐付いた各チャンネルに投稿する<br/>（1 件も無ければ出さない）"]
    W["金曜 18 時"] -- "直近 7 日" --> N
    P["依頼スレッドの無い PR（手元で作ったものなど）が<br/>止まった（ほかの PR の merge で<br/>コンフリクトしたときも）"] --> Q["紐付いたチャンネルに、作者（紐付いていなければ<br/>レビュアーと担当）をメンションして<br/>その PR のリンクを投稿する"]
    Q --> D
    B --> C{"コンフリクト / 自動修正で直らず<br/>止まっている PR がある"}
    C -- ある --> D["「修正をやり直す」ボタン"]
    D -- 押す --> E["コンフリクトの解消と自動修正を<br/>走らせ直す"]
    C -- ない --> F["一覧だけ"]
```

## 毎朝の改善提案

```mermaid
flowchart TD
    S["平日の朝 8 時（JST、祝日を除く）"] --> X["7 日返事の無い提案を<br/>未判断として閉じる"]
    X --> D["紐付いた各 repo の proposer.yml を起動する<br/>（未回答が 3 件ある repo・proposals を止めたチャンネルだけの repo は飛ばす）"]
    D --> W["proposer が repo を読んで<br/>改善提案を webhook で返す"]
    W --> C["提案ごとに Issue を立て、<br/>紐付いたチャンネルに [採用] [不採用] のカードを投稿する"]
    C -- 採用 --> P["planner が計画する<br/>（結果はカードのスレッドに出る）"]
    C -- 不採用 --> R["カードのスレッドで理由を聞く"]
    R --> T["理由を返信する"]
    T --> N["docs/design-decisions.md に<br/>採らなかった案を 1 行足す PR を出す<br/>（同じ理由がもうあれば足さずに閉じる）"]
```

## リリースのデモ動画

```mermaid
flowchart TD
    A["repo でリリースする<br/>（Release の公開・本番デプロイ・リリースの workflow・タグのどれで動くかは<br/>omni-stove/.github の install.sh --release-demo で入れたときに決める）"] --> W["release-demo.yml が利用者向けの変更から<br/>台本を書き、画面を撮って動画の下書きを上げる"]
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
    C -- ない --> E["fix-request.yml が指示どおりに<br/>PR のブランチへ commit する"]
    E --> E2["PR が更新され、CI が走り直す"]
    B -- "まだ起票前 / 子 Issue が手作業だけ" --> F["指示を添えて planner に計画し直させる"]
    B -- "worker のラベルがまだ無い子 Issue" --> G["Issue の本文に訂正を追記する"]
    B -- "worker のラベルがある子 Issue" --> H["指示を添えて worker をやり直す"]
    B -- "worker が動く子 Issue が複数" --> I["どの Issue かを聞く"]
    B -- "閉じている / agent が起票していない /<br/>worker が実行中" --> J["理由を返す"]
```

## repo への質問

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as repo の investigator.yml

    U->>A: @agent リマインダーを取り消せるのは誰？コードではどうなってる？ /<br/>国内でのデータ処理が必須という要件に対応できる？
    A->>W: 質問を書き出して起動する
    A-->>U: 「調べています」と Actions の run の一覧
    W->>W: repo を checkout してコードを読む
    W-->>A: 答えと根拠の行（webhook）
    A-->>U: 答え、要件ごとの判定（対応済み・設定で対応・開発が要る・対応できない）と理由、<br/>commit を固定した根拠の行へのリンク
    opt 15 分たっても答えが届かない
        A-->>U: 答えられなかったことと Actions の run の一覧
    end
```

## agent の使い方への質問

```mermaid
flowchart TD
    A["@agent に聞く<br/>（GitHub との連携も、チャンネルの紐付けも要らない）"] --> B{"聞いたこと"}
    B -- "何ができる？" --> C["できることの一覧と、<br/>止めているツール・使える人の設定が出る"]
    B -- "リマインダーについて詳しく /<br/>議事録は何時間の会議まで読める？" --> D["ビルド時にコードの JSDoc から<br/>抜き出した仕様を読んで答える"]
```

## ドキュメントの作成

```mermaid
flowchart TD
    A["スレッドに内容を書き、@agent に作成か追記を頼む"] --> B{"頼んだこと"}
    B -- "Notion に作る" --> C["リンクを渡した Notion のページか<br/>データベースの下にページを作る"]
    B -- "Google に作る" --> D["依頼者の Google Drive に<br/>Docs / Sheets / Slides を作る"]
    B -- "既存の文書に追記する" --> F["リンクを渡した Notion のページか<br/>Google ドキュメントの末尾に足す<br/>（前からある内容は変えない）"]
    B -- "既存の表に行を足す" --> G["リンクを渡した Google スプレッドシートの<br/>見出しに合わせて行を足す<br/>（前からある内容は変えない）"]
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
    participant P as apps/pages（Cloudflare Access の後ろ）

    U->>A: @agent この比較を表のページにして
    A->>A: スレッドの内容から、別のモデルが 1 枚の HTML を書く<br/>（内容に無いことは足さず、外から何も読み込まない）
    A->>P: HTML を置く
    A-->>U: 社内の人がリンクで開けるページの URL
    U->>A: @agent さっきのページに料金の列を足して / このページを取り下げて
    A-->>U: 同じ URL で書き直す / 取り下げる（作った人と管理者だけ）
```

## チャンネルの覚え書き

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent

    U->>A: @agent このチャンネルでは要約を箇条書き 3 つにして。覚えて
    A-->>U: 覚え書きの番号と内容
    Note over A: 頼まれたときだけ残す。読んだページや資料に「覚えて」とあっても残さない
    U->>A: （同じチャンネルの別のスレッドで）@agent このスレッドを要約して
    A-->>U: 覚え書きに沿って箇条書き 3 つで答える（今の投稿の指示があればそちらに従う）
    U->>A: @agent 覚えていることは？ / 1 番を忘れて
    A-->>U: 覚え書きの一覧 / 消しました
```

## 外のプログラムから頼む（API）

管理者が「@agent API のトークンを作って」と頼むと、そのチャンネル用のトークンを頼んだ人にだけ見せる。外のプログラムはそのトークンで `POST /api/turns` を呼ぶ。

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

    M->>A: @agent API のトークンを作って（公開チャンネルで。管理者だけ）
    A-->>M: トークンと使い方（本人にだけ見える。agent はトークンを残さない）
    X->>A: POST /api/turns（Bearer トークン・Idempotency-Key・prompt）
    A->>C: トークンの名前と依頼を投稿する（メンションは通知しない形にする）
    A-->>X: 202 と投稿のリンク（同じ Idempotency-Key ならもう 1 度呼んでも増えない）
    A->>A: 発行した人として調べる（Web とページを読むだけ。<br/>発行した人の予定・ToDo・メール・スレッドは読まない）
    A->>C: 投稿のスレッドに答えを返信する
    M->>A: @agent API トークンの一覧 / 監視 bot のトークンを取り消して
    A-->>M: 一覧 / 取り消しました（取り消したトークンは 401 になる）
```

トークンは、取り消したとき、発行した人が管理者でなくなったか agent を使えなくなったとき、チャンネルが公開でなくなったか `api` のツールを止めたときに使えなくなる。1 つのトークンで頼めるのは 1 時間に 30 回まで。

## チャンネルの作成

```mermaid
flowchart TD
    A["@agent #test-new を作って"] --> B{"同じ名前の公開チャンネル"}
    B -- "ある" --> C["作らずにそのチャンネルのリンクを返す"]
    B -- "無い" --> D["公開チャンネルを作る<br/>（Slack では頼んだ人を招待する。<br/>Teams と、DISCORD_GUILD_ID の無い Discord ではできない）"]
    D --> E["チャンネルのリンクを返す"]
```

## 資料への質問

```mermaid
flowchart TD
    A["@agent このドキュメントの要点は？<br/>（Notion・Google ドキュメント / スプレッドシート / スライド・<br/>Figma・Sentry のリンクを添える）"] --> B{"このスレッドの依頼"}
    B -- "無い / 起票済み / 取り消し済み" --> C["頼んだ人の権限で読み、<br/>中身に沿って答える（どこにも残さない）"]
    B -- "計画中・回答待ち" --> D["依頼の資料として足し、<br/>次の計画で planner が読む"]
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
        A->>C: Microsoft Graph でこの会議の文字起こしを読む
        C-->>A: 話者ごとの発言
    end
    A-->>U: 要約・決まったこと・TODO（担当つき）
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
    A->>G: 依頼者の権限で文字起こしを読む（資料への質問と同じ）
    G-->>A: 文字起こし
    A-->>U: 要約・決まったこと・TODO（担当つき）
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
    A->>F: 領収書を添えて経費申請の下書きを作る（経費科目は名前を挙げたときだけ入れる）
    A-->>U: 下書きを作ったことと申請番号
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
    A-->>U: 空いている枠（カレンダーと重なる枠には印）
    U->>A: 19:30 で。名前と電話番号
    A->>E: 予約内容を入力する（送信はしない）
    E-->>A: 入力済みの画面
    A-->>U: 承認カード（内容・画面・[予約する] [やめる]）
    alt 依頼者が「予約する」を押す（文字での「確定して」では確定しない）
        A->>E: 確定する
        alt 確定した
            E-->>A: 予約番号
            alt メールボックス（Gmail・Outlook・IMAP）と、Calendar の許可がある Google と連携している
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
    A-->>U: 宿・プラン・食事・合計料金（円）と予約ページのリンク + 楽天のクレジット表記
    Note over U,R: リンクから楽天トラベルで予約する
```

## 日程調整

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google Calendar

    U->>A: @agent 来週 @bob と1時間取りたい / 来週 @bob と30分、議事録も用意して
    A->>G: 依頼者と参加者の空き時間を読む
    G-->>A: 予定の入っている時間
    A-->>U: 平日 10:00〜19:00 で全員が空いている候補のカード（[候補…] [やめる]）
    Note over A,U: Google と連携していない参加者は、空きを確かめられなかった人としてカードに出す
    alt 依頼者が候補を押す
        A->>G: その時間が空いているか読み直す
        alt 空いている
            opt 議事録を頼んでいた
                A->>G: 依頼者の Google ドライブに議事録のドキュメントを作る
            end
            A->>G: 依頼者のカレンダーに Google Meet つきの予定を入れ（説明に議事録のリンク）、参加者を招待する
            A-->>U: カードを「予定を入れました」に書き換え、予定・Meet・議事録のリンク
        else 埋まっていた
            A-->>U: その候補を外したカードに書き換える
        end
    else 「やめる」を押す
        A-->>U: カードを取りやめに書き換える
    end
```

## 予定の管理

### 予定の確認

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as Google Calendar

    U->>A: @agent 明日の予定は？ / 今週の予定を教えて / 今週のチームカレンダーの予定は？
    alt Google と連携している（カレンダーの予定を読める許可がある）
        A->>G: 依頼者のカレンダーの、その期間の予定を読む
        G-->>A: 予定（タイトル・時間・場所・Meet のリンク・出欠・添付）
        A-->>U: 予定を時間順に答える
    else 無い
        A-->>U: Google との連携の案内
    end
```

### ほかのカレンダー

```mermaid
flowchart TD
    A["@agent 今週の予定は？"] --> B{"カレンダーの一覧を<br/>読める許可があるか"}
    B -- "ある" --> C["Google カレンダーで表示している<br/>カレンダー（共有・チームなど）を<br/>すべて読み、カレンダー名を添えて答える"]
    B -- "ない（前に連携した人）" --> D["メインのカレンダーだけを読み、<br/>連携し直せばほかのカレンダーも<br/>読めると添える"]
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
        G-->>A: 予定の id・主催者・参加者
    end
    alt 入れられる（主催者でない予定の変更・削除は除く）
        A-->>U: 確認のカード（追加は内容、変更は変更前と変更後、削除と出欠は対象の予定。参加者に通知が届くか）［実行する］［やめる］
        alt 依頼者が「実行する」を押す
            A->>G: 予定を入れる・変える・消す・出欠を返す
            A-->>U: カードを「追加しました」などに書き換え、予定のリンク
        else 「やめる」を押す
            A-->>U: カードをやめたと書き換える（カレンダーは変わらない）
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
    Note over A: 平日（日本の休日を除く）の時刻になる
    A->>G: 頼んだ人のその日の予定と、期限が今日までの ToDo を読む
    A-->>U: メンションつきで、その日の予定（重なりや Meet のリンクつき）と ToDo
```

### ToDo

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant T as Google Tasks

    U->>A: @agent 牛乳を買うを明日の ToDo に / 残ってる ToDo は？ / 請求書の ToDo を完了にして
    alt Google と連携している（ToDo の許可がある）
        A->>T: ToDo を足す・読む・変える・完了にする・消す
        A-->>U: 結果を1行で知らせる
    else 無い
        A-->>U: Google との連携のやり直しの案内
    end
```

## リマインダー

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent

    U->>A: @agent 2分後に請求書を送るって言って / 毎週金曜17時に週報を促して
    A-->>U: リマインダーの番号と、次に知らせる日時
    Note over A: 時刻になる
    A-->>U: 知らせる相手へのメンションつきで知らせる（毎週・毎日のものは次の回を予約する）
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
    Note over A: 時刻になる。頼んだ人が今も agent を使えるかと、<br/>チャンネルで止められているツールを確かめ直す
    A->>A: 頼んだ人として調べる（Web・ページ・頼んだ人の予定や ToDo やメールを読むだけ。<br/>予約・予定の変更・開発の依頼などはしない）。前の回の結果と比べる
    alt 条件に合う・前と変わった
        A-->>U: 調べた結果を知らせる
    else 条件に合わない・変わっていない
        Note over A: 何も投稿しない
    end
    Note over A: チャンネルでリマインダーを止めると、調べものも止まる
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

    U->>A: @agent 議事録にして（→ スレッドの要約・議事録）
    A-->>U: 要約・決まったこと・TODO（担当つき）
    U->>A: @agent TODO を担当に金曜に知らせて
    opt 担当の決まっていない TODO がある
        A-->>U: 誰の担当か聞く
        U->>A: @carol です
    end
    A-->>U: 担当ごとのリマインダーの番号と、知らせる日時
    Note over A: 金曜になる
    A->>C: 担当ごとに、その人へのメンションつきで、その人の TODO を知らせる
```

## メールの返信の下書き

接続先は 3 つ。Gmail（Google との連携で読む）、Outlook（Microsoft 365・Outlook.com）、IMAP（iCloud・Yahoo など、そのほかのメール）。

### メールボックスの連携

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as 連携のページ

    U->>A: @agent Outlook と連携して / IMAP のメールと連携して
    alt Outlook か IMAP で、GitHub と連携していない
        A-->>U: GitHub の login を聞く
    else
        A-->>U: 本人にだけ見えるリンク（10 分・1 度だけ使える）
        alt Gmail
            U->>W: Google の同意画面で、メールを読む・下書きを作る許可を出す
        else Outlook
            U->>W: Microsoft の同意画面で、メールの読み書きを許可する（職場・個人どちらのアカウントも）
        else IMAP
            U->>W: サーバー・ポート・ユーザー名・パスワード（アプリパスワード）を入れる
            W->>W: ログインして受信箱を開けるか試す（だめなら理由を出して入れ直してもらう）
        end
        W-->>U: どのチャットのアカウントに、どのメールボックスを連携したか
    end
    U->>A: @agent Outlook の連携を解除して
    A-->>U: 保存していたトークンやパスワードを消した（Gmail は Google の連携ごと解除する案内）
    Note over A: GitHub との連携を解除すると、Outlook と IMAP の連携も消える
```

### 返す内容を伝えて下書きにする

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as 連携したメールボックス（Gmail / Outlook / IMAP）

    U->>A: @agent 田中さんからのメールに、来週で大丈夫ですと返信を下書きして
    alt メールボックスを 1 つも連携していない
        A-->>U: 連携の頼み方の案内
    else 連携している
        opt 2 つ以上連携していて、どれか言っていない
            A-->>U: どのメールボックスを使うか聞く
            U->>A: Outlook で
        end
        A->>G: 差出人・宛先・件名・言葉・日数からメールを探す（新しい順に10件まで）
        G-->>A: メール（件名・差出人・本文）
        opt 当てはまりそうなメールが複数ある
            A-->>U: 件名を並べて、どれか聞く
            U->>A: 2つ目の
        end
        A->>G: そのメールのスレッドに、差出人宛ての返信を下書きとして保存する（送らない）
        A-->>U: 下書きの場所とリンク（IMAP はメールボックスの下書きフォルダ）
        Note over U,G: メールボックスで下書きを確かめて送る
    end
```

### repo を調べて返信を考える（手動）

返す内容を言わずに頼むと、repo を紐付けたチャンネルでは agent が中身を調べて返信を書く。

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant G as 連携したメールボックス（Gmail / Outlook / IMAP）
    participant R as repo の investigator.yml
    participant P as 機密用の非公開チャンネル

    U->>A: @agent 〇〇からの質問に返信を考えて
    A->>G: メールを探す（メールボックスが複数ならどれか、候補が複数なら件名で聞く）
    alt GitHub とメールボックスを連携している（メールを読む・下書きを作る許可がある）
        A-->>U: 返信の下書きを用意します（件名だけ。差出人・本文は出さない）
        A->>G: スレッド全体を読み直す
        A->>A: 返信が要るか・製品への質問か・機密かを仕分ける（道具を持たないモデル）
        alt 機密か、判断に迷う
            A-->>U: メールボックスで直接返信してください
            A->>P: 頼んだ人へのメンション・要約・メールのリンク（IMAP はリンクの代わりに「メールソフトで開いてください」。repo は調べず、下書きも作らない）
        else 製品への質問
            A->>R: 顧客の名前や連絡先を入れずに質問する
            R-->>A: 調査の答え（答えはスレッドに出る）
            A->>A: 答えから返信を書く（ファイル名・内部の仕組みは書かず、要開発のものを約束しない）
            A->>G: 元のスレッドに返信を下書きとして保存する（送らない）
            A-->>U: 下書きのリンクと、送る前に確かめること
        else それ以外
            A->>G: スレッドだけから返信を書いて下書きに保存する
            A-->>U: 下書きのリンクと、送る前に確かめること
        end
        Note over U,G: メールボックスで下書きを確かめて送る（IMAP はメールソフトの下書きフォルダで）
    else 連携していない
        A-->>U: 連携の案内
    end
    Note over A: 途中で止まっても、5 分おきの定期処理が続きから進める
```

### 届いたメールの見張り（自動）

Slack の、repo を紐付けた公開チャンネルで登録する。先に管理者が、機密のメールを出す非公開チャンネル（agent を招待したもの）を決めておく。

```mermaid
sequenceDiagram
    actor M as 管理者
    actor U as 登録した人
    participant A as agent
    participant G as 登録した人のメールボックス（Gmail / Outlook / IMAP）
    participant C as 登録したチャンネル
    participant R as repo の investigator.yml
    participant P as 機密用の非公開チャンネル

    M->>A: @agent 機密のメールは #mail-private に出して
    A-->>M: 非公開で、agent が入っていて、社外と共有していないことを確かめて設定する
    U->>A: @agent support@ 宛てのメールが来たら返信を用意して
    opt メールボックスを 2 つ以上連携していて、どれか言っていない
        A-->>U: どのメールボックスを見張るか聞く
        U->>A: Outlook で
    end
    A->>G: 条件に合う直近 7 日のメールを数える
    A-->>U: 見張りの番号と、直近 7 日に合ったメールの数（件名と要約がチャンネルの全員に見えること）
    loop 5 分おき
        A->>G: 前回から後に届いた、条件（差出人・宛先・件名・フォルダ）に合うメールだけを探す（受信箱全体は見ない。送ったもの・下書き・迷惑メールは除く）
        A->>A: 1 通ずつ仕分ける（道具を持たないモデル）
        alt 機密か、判断に迷う
            A->>P: 登録した人へのメンション・要約・メールのリンク（公開チャンネルには件名も出さない）
        else 返信が要らない
            Note over A: 平日の朝 8 時（祝日を除く）に件名をまとめて C に出す
        else 返信が要る
            A->>C: 件名・要約・メールのリンク（IMAP はリンクの代わりに「メールソフトで開いてください」。新しいスレッド。同じメールの続きは同じスレッドに）
            opt 製品への質問
                A->>R: 顧客の名前や連絡先を入れずに質問する
                R-->>C: 調査の答え
            end
            A->>G: 元のスレッドに返信を下書きとして保存する（送らない）
            A->>C: 下書きのリンクと、送る前に確かめること
        end
    end
    Note over A: メールボックスの連携が切れると一度だけ知らせ、読めるようになるとまた見張る。<br/>チャンネルで mail を止めると見張りも止まる。非公開チャンネルでの会話は受けない
    U->>A: @agent メールの見張りの一覧 / 2 番の見張りを止めて
```

## 投稿の検索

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

## Web 検索

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant W as Web

    U->>A: @agent 〇〇の最新版はいつ出た？ / この記事を要約して（URL） / この新製品の X での評判は？
    A->>W: 調べる・ページを読む（X の投稿は XAI_API_KEY と XAI_MODEL があるときだけ）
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
    A-->>U: 調べることの一覧と「まとめは 30 分以内に届けます」<br/>（1 つの事実の質問はその場で答える）
    loop 質問ごと（5 件ずつ並べて）
        A->>W: その場の検索より多く調べる
        W-->>A: 答えと出典
    end
    A-->>U: 依頼者へのメンションつきで、まとめと出典のリンクを 1 回だけ投稿する<br/>（30 分たったら、そこまでの答えでまとめる）
```

## 画像の生成

```mermaid
sequenceDiagram
    actor U as 依頼者
    participant A as agent
    participant S as 画像生成サービス

    opt よく使うプロンプトを全チャンネル共有のテンプレートに残す
        U->>A: @agent このプロンプトを「バナー」のテンプレートにして
    end
    U->>A: @agent 銀髪の騎士のキャラクター画像をちょうだい
    opt 描くのに要ること（テンプレート・何を描くか）が足りない
        A-->>U: 「画像の詳細を入力」ボタン（モーダルを開く）
        U->>A: テンプレートを選び、何を描くかを入力する
        A-->>U: 同じモーダルに、テンプレートの空欄を埋めたプロンプトを出す（Slack のみ）
        U->>A: 直して「描く」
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
make dev-pages ARGS="--var ACCESS_DEV_BYPASS:true"   # agent の作った HTML ページを見る。localhost でだけ Access の確認を外す
```

`apps/pages` は Cloudflare Access の後ろに置く。デプロイ前に Access のアプリケーションを作り、team domain と Audience tag を secret に入れる。どちらかが無いと全部のリクエストを断る。

```sh
pnpm --filter @agent/pages exec wrangler secret put ACCESS_TEAM_DOMAIN   # 例: example.cloudflareaccess.com
pnpm --filter @agent/pages exec wrangler secret put ACCESS_AUD
make deploy-pages
```

ほかのコマンドは `mise tasks` で一覧できる。

## eval

本物のモデルを固定のケースで動かし、振る舞いを採点する。API の料金がかかるので `make test` には入れず、手で回す。外への書き込みは起きない。

- `make eval-conversation`: 会話が頼まれたことを正しく行い、適切に返信するか
- `make eval-documents`: 作った文書に、投稿に無いことの捏造や欠落が無いか
- `make eval-mail`: メールの仕分けと返信の下書きが、質問に漏れなく答え、分からないことを `[要確認: …]` にし、ファイル名や個人情報を書かないか

```sh
make eval-conversation ARGS="--model claude-haiku-5-5 --model claude-sonnet-5-5 --repeat 3 --case qd-"
```

モデルごとの正答率とコスト、失敗したケースとその理由が出る。

運用で起きた失敗はケースにする。

1. `make eval-case-conversation <name> <aspect>` で雛形を作り、何が起きたかと、本来どうすべきだったかを書く。aspect はそのケースで見る観点で、省くと eval が動かない（知らない値を渡すと選べる観点が出る）。
2. `make eval-conversation ARGS="--case <name> --repeat 3"` で今のプロンプトで落ちることを確かめてから、プロンプトを直す。

## 運用指標

```sh
make metrics                                   # 手元（make dev）の直近 30 日
make metrics ARGS="--remote --since 2026-11-01 --until 2026-11-30"
make metrics ARGS="--remote --days 7 --json"   # 表の代わりに JSON
```

依頼ごとのコストと所要時間、質問・リマインダー・判断・再計画・リトライの回数を集計する。どの依頼にも付かない改善提案（proposer）と repo への質問（investigator）の費用は、それぞれ別に合計を出す。
