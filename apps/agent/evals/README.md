# evals

本物の Anthropic API でモデルを動かし、固定のケースで振る舞いを採点する。API を呼んでお金がかかるので、`pnpm test`（`make test`）には入れず、`make` のタスクで手で回す。

## 会話の tool 振り分け（conversation/）

`Conversation`（src/conversation/conversation.ts）に1ターン分の投稿を渡し、どの tool をどの引数で呼んだか・返信が何だったかを採点する。観点は `SYSTEM_PROMPT`（src/conversation/prompt.ts）の Rules で、一覧は [conversation/aspects.json](conversation/aspects.json) にある。

GitHub・D1・Thread の SQLite・資料・Notion・Google・リマインダーはすべて fake とインメモリの SQLite に差し替えてあり、外への書き込みは起きない。fetch も Anthropic API 以外には繋がらないようにしてある。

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

1件1ファイルで `conversation/cases/<name>.json` に置く。ファイル名がケースの ID になる。名前は観点の略号から始める（`qd-` 質問と判断、`ord-` 序数、`ct-` custom_text、`rp-` replan、`am-` amend_issue、`bt-` 計画中の新規依頼、`ur-` 出していない tool の理由、`lc-` リンクの中身、`ec-` 取り消し、`pg-` 進捗）。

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
