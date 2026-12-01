# evals

本物のモデルを固定のケースで動かし、振る舞いを採点する。API の料金がかかるので、`make test` には入れず手で回す。外への書き込みは起きない。

| コマンド | 測ること |
| --- | --- |
| `make eval-conversation` | 会話が正しい tool を正しい引数で呼び、適切に返信するか |
| `make eval-documents` | 作った文書が投稿に書かれたことだけから書かれているか（捏造・欠落が無いか） |

## 回す

```sh
export ANTHROPIC_API_KEY=sk-ant-...
make eval-conversation
make eval-conversation ARGS="--model claude-haiku-5-5 --model claude-sonnet-5-5 --repeat 3 --case qd-"
```

モデルごとの正答率とコスト、失敗したケースとその理由が出る。

## 運用で起きた失敗をケースにする

1. `make eval-case-conversation <name>` で雛形を作り、何が起きたかと、本来どうすべきだったかを書く。
2. `make eval-conversation ARGS="--case <name> --repeat 3"` で今のプロンプトで落ちることを確かめてから、プロンプトを直す。
