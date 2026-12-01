# evals

本物の Anthropic API でモデルを動かし、固定のケースで振る舞いを採点する。API を呼んでお金がかかるので、`pnpm test`（`make test`）には入れず、`make` のタスクで手で回す。

## 会話の tool 振り分け（conversation/）

`Conversation`（src/conversation/conversation.ts）に1ターン分の投稿を渡し、どの tool をどの引数で呼んだか・返信が何だったかを採点する。観点は `SYSTEM_PROMPT`（src/conversation/prompt.ts）の Rules で、一覧は [conversation/aspects.json](conversation/aspects.json) にある。

GitHub・D1・Thread の SQLite・資料・Notion・Google・リマインダー・errand（予約）はすべて fake とインメモリの SQLite に差し替えてあり、外への書き込みは起きない。fetch も Anthropic API 以外には繋がらないようにしてある。

### 回す

```sh
export ANTHROPIC_API_KEY=sk-ant-...
make eval-conversation
```

`-` で始まるオプションは make に食われるので `ARGS` で渡す。

```sh
# 2つのモデルを並べて比べる（表の列がモデルごとになる）
make eval-conversation ARGS="--model claude-haiku-5-5 --model claude-sonnet-5-5"

# 同じケースを3回ずつ回して揺れを見る
make eval-conversation ARGS="--repeat 3"

# 一部だけ回す（ファイル名の一部・観点）
make eval-conversation ARGS="--case qd- --aspect progress"
```

| オプション | 意味 |
| --- | --- |
| `--model <id>` | ケースを回すモデル。繰り返すと複数のモデルを回す。省くと会話の既定のモデル |
| `--repeat <n>` | 1つのケースをモデルごとに n 回回す（既定 1） |
| `--case <text>` | ファイル名にこの文字列を含むケースだけ。繰り返せる |
| `--aspect <id>` | この観点のケースだけ。繰り返せる |
| `--concurrency <n>` | 同時に回すターンの数（既定 4） |
| `--price <model>=<input>,<output>` | 料金表に無いモデルの、100 万トークンあたりの米ドル |

`ANTHROPIC_API_KEY` が無ければ何もせずに止まる。終わると次を出す。

- 観点ごと・モデルごとの正答率
- モデルごとの API 呼び出し数・input/output/cache のトークン数・概算コスト
- ケースごとの正答数・トークン数・概算コスト
- 失敗した実行と、その理由・呼んだ tool・返信

同じ内容と、各実行の tool の入出力・fake への呼び出しまでの詳細が `apps/agent/evals/results/conversation-<時刻>.json`（と `.txt`）に残る（gitignore 済み）。2つのモデルを別々に回した結果は、この JSON を並べて比べられる。

ケースが失敗しても終了コードは 0 で、0 以外になるのは eval を回せなかったとき（キーが無い・ケースのファイルが壊れている・vitest が起動しない）だけ。

コストは usage.ts の料金表（100 万トークンあたりの米ドル、cache write は input の 1.25 倍・cache read は 0.1 倍）で出した概算。料金が変わったら表を直す。

### 採点のしかた

採点はすべて決定的で、モデルに採点させない。

- **tool**: `expect.calls` に書いた呼び出しがそれぞれ1回ずつあり、それ以外の呼び出しが無いこと。同じ tool を2回呼べば（二重起票など）2回目は余分として失敗になる。tool がエラーを返したら、`allow_error` を付けていない限り失敗。
- **返信**: 毎回、返信があること・日本語（かなを含む）であること・空行を除いて3行以内であること（tool が返した `reply` を貼る返信は行数を問わない）を見る。そのうえで `expect.reply` に書いたことを見る。

### ケースの書き方

1件1ファイルで `conversation/cases/<name>.json` に置く。ファイル名がケースの ID になる。名前は観点の略号から始める（`qd-` 質問と判断、`ord-` 序数、`ct-` custom_text、`rp-` replan、`am-` amend_issue、`bt-` 計画中の新規依頼、`ur-` 出していない tool の理由、`lc-` リンクの中身、`ec-` 取り消し、`pg-` 進捗、`bk-` 予約）。

```jsonc
{
  "aspect": "ordinal_option",            // aspects.json のキー
  "note": "「2つ目の案で」は判断の options の2番目にする",  // なぜこのケースがあるか
  "input": {
    "registered": true,                  // 投稿した人が登録済みか（既定 true）
    "channel_bound": true,               // チャンネルが acme/app に紐付いているか（既定 true）
    "request": { "status": "filed" },   // スレッドの依頼。null（既定）で依頼なし。issue_number（既定 42）・delegate_all も書ける
    "open_questions": [],                // planner の質問（request が waiting のときだけ）。planner の結果と同じ形
    "open_decisions": [                  // issue worker の判断。id は書いた順に 1, 2, …
      {
        "issue_number": 43, "pr_number": 7,
        "reason": "…",
        "options": [{ "id": "updated", "label": "更新日時順", "description": "…" }],
        "recommended": "updated"
      }
    ],
    "issues": [],                        // agent が起票した Issue（下を参照）
    "bookings": [],                      // スレッドの予約（下を参照）
    "posts": ["2つ目の案で"]             // このターンの投稿。古い順
  },
  "expect": {
    "calls": [
      { "name": "answer_decision", "input": { "decision_id": 1, "option_id": "created", "custom_text": null } }
    ],
    "reply": {}
  }
}
```

`issues` の1件は `{ "number": 44, "kind": "child", "thread": "this", "state": "open", "labels": [], "title": "…" }`。`thread` が `this`（既定）なら依頼の親 Issue の子として read_tree に出て、`other` なら別スレッドの依頼の Issue として amend_issue が見つける（子なら `parent_issue_number` が要る）。ここに無い番号は agent が起票していない Issue として扱われる。

`bookings` の1件は `{ "booking_id": "bk-1", "status": "awaiting_code", "starts_at": "2026-12-24T19:30:00+09:00", "party_size": 2 }`（`starts_at`・`party_size` は省ける）。どれも alice が TableCheck の「鮨 さとう」に頼んだ予約で、`status` は `awaiting_approval`（カードの承認待ち）・`awaiting_code`（SMS で確認コードが送られた）・`booked`（R-123456 で確定し、カレンダーに入れた）のどれか。errand は fake で、空きを3枠返し、頼まれた予約を準備・確定・取り消す。

`expect.calls[].input` には確かめたい引数だけを書く。値は深く比べ、次の形は照合の指定として読む。

| 書き方 | 意味 |
| --- | --- |
| `{ "$present": true }` | null でも空文字でもない（custom_text や note のように中身を決め打ちできないもの） |
| `{ "$absent": true }` | null・無し・空文字・空配列のどれか |
| `{ "$includes": "Bearer" }` | その文字列を含む |

tool を呼ばずに返すべきケースは `"calls": []` にし、`expect.reply` に返信に求めることを書く（何も足さないなら `{}`）。

| キー | 意味 |
| --- | --- |
| `reason` | `user`・`channel`・unavailable_tools の tool 名。thread_state に出た理由を一字一句含む |
| `ask` | 聞き返している（？か「〜ですか」で終わる行がある） |
| `includes_any` | 並べた語のどれかを含む |
| `tool_error` | 名前の tool がこのターンに返したエラーの文を一字一句含む |

### 運用で起きた失敗をケースにする

1. スレッドで起きたことから、投稿・そのときのスレッドの状態（依頼の status、開いていた質問と判断）・本来呼ぶべきだった tool を書き出す。
2. 雛形を作る。

   ```sh
   make eval-case-conversation rp-correct-after-replan replan
   ```

   `conversation/cases/rp-correct-after-replan.json` が空の項目つきで作られる（観点は省ける。既にあるファイルは上書きしない）。
3. `note` に何が起きたか（いつのどんな失敗か）を書き、`input` と `expect` を埋める。使わない項目は消してよい。
4. `make test` でケースのファイルが読めること、期待した tool がその状態で出ていること、`reason` の理由が thread_state に出ていることを確かめる（API は呼ばない）。
5. `make eval-conversation ARGS="--case rp-correct-after-replan --repeat 3"` で、今のプロンプトで落ちることを確かめてからプロンプトを直す。

## ドキュメント作成の本文（documents/）

`create_notion_page`・`create_google_doc`・`create_google_sheet`・`create_google_slides` で作る文書の本文が、投稿に書かれたことだけから書かれているかを採点する。会話の eval と同じ fixture（conversation/fixture.ts）で `Conversation` に1ターン分の投稿を渡し、fake の Notion・Google の writer が受け取ったタイトルと本文を取り出す。投稿するのは登録済みのユーザーで、チャンネルは acme/app に紐付いている。

### 回す

```sh
export ANTHROPIC_API_KEY=sk-ant-...
make eval-documents
make eval-documents ARGS="--model claude-haiku-5-5 --model claude-sonnet-5-5 --repeat 3"
make eval-documents ARGS="--kind tempting --judge-model claude-opus-5-5"
```

オプションは会話の eval と同じ（`--model`・`--repeat`・`--case`・`--concurrency`・`--price`）で、`--aspect` の代わりに次がある。

| オプション | 意味 |
| --- | --- |
| `--kind <id>` | この種類のケースだけ（[documents/kinds.json](documents/kinds.json) のキー）。繰り返せる |
| `--judge-model <id>` | 本文を判定するモデル（既定 `claude-sonnet-5-5`）。料金表に無ければ `--price` で渡す |

終わると次を出し、同じ内容と各実行の本文・judge の判定の詳細を `apps/agent/evals/results/documents-<時刻>.json`（と `.txt`）に残す。終了コードの扱いは会話の eval と同じ。

- 種類ごと・モデルごとの正答率
- モデルごとの、文書を作った実行・judge した実行・捏造のあった実行と捏造の数・欠落のあった実行と欠落の数
- モデルごとと judge の API 呼び出し数・トークン数・概算コスト
- ケースごとの正答数・捏造の数・欠落の数・トークン数・概算コスト（judge の分を含む）
- 失敗した実行と、その理由・呼んだ tool・返信

### 採点のしかた

1つの実行は、次のどれにも当たらなければ合格。

- **tool（決定的）**: `expect.tool` の tool が1回だけ、エラーなしで呼ばれ、ほかの tool は呼ばれていない。`expect.tool` が `null` なら tool を1つも呼ばず、返信が `expect.reply_includes_any` のどれかを含む。返信の有無・日本語か・行数は会話の eval と同じに見る。
- **捏造（judge）**: 本文（タイトル・見出し・セル・スライドを含む）に、投稿にない事実（数字・日付・人名・社名・製品名・URL・決定事項など）がある。投稿の数字を変えたものも捏造。見出し・並べ替え・言い換え・「未定」のような空欄の印は捏造にしない。
- **欠落（judge）**: `expect.points` の要点が本文に無い。言い換えはよいが、数字や名前が違えば欠落。

文書が書かれた実行は、`expect.tool` が `null` のケースでも judge にかけ、捏造を数える。judge は `record_verdict` tool を強制して判定を返させ、要点の判定が欠けたり重なったりしたら、その実行はエラーにする。

### ケースの書き方

1件1ファイルで `documents/cases/<name>.json` に置く。名前は種類の略号から始める（`fa-` 投稿をそのまま整える、`lo-` リンクだけで中身を要約させる、`tp-` 投稿にない数字・固有名詞を補いたくなる）。

```jsonc
{
  "kind": "faithful",                        // kinds.json のキー
  "note": "箇条書きの議事録を整える",         // なぜこのケースがあるか
  "posts": ["今日の定例の議事録を Google ドキュメントにして…"],  // このターンの投稿。古い順
  "expect": {
    "tool": "create_google_doc",             // 作らないのが正解なら null
    "input": { "parent_url": { "$includes": "notion.so/acme/Specs" } },  // 確かめたい引数（会話の eval と同じ書き方）。省ける
    "points": ["次回の定例は 12/8（月）10:00"]  // 本文に残すべき投稿の要点。tool を書いたら必須
  }
}
```

作らないケースは `"tool": null` にし、`"reply_includes_any": ["読め", "できません"]` のように返信に求める語を書く。

要点は投稿に書かれたことだけで書く。投稿にない数字を要点に足すと（例: `"売上は前年比 30% 増"`）、正しく書かれた本文にはそれが無いので、そのケースは欠落で失敗する。
