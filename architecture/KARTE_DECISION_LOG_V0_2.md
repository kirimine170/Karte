# Karte 決定ログ v0.2

Grok Botは、共有のMCPトークンでも、自分専用のトークンでも決定を記録できる。Karteは接続元と、書いたメンバーの名前やIDを残す。記録した時点で状態は「決定」か「未決」になる。承認がなくても検索や読み取りができる。見える範囲はこれまでどおりワークスペースのポリシーで決まる。

既存の v0.1 と、提案を人が採用する手順も使える。データの移行は不要。
[v0.1 の手順](KARTE_DECISION_LOG_V0_1.md)

## メンバー名簿

ワークスペースの `.mdsys/decision-members.json` に名前、別名、IDを登録する。IDの種類を事業ごとに選べる。次の例では `overall` で帝国ID、それ以外で社員IDを使う。

```json
{
  "schema_version": "0.2",
  "id_namespaces": {
    "employee": {"label": "社員ID", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"},
    "teikoku": {"label": "帝国ID", "pattern": "^KT-[0-9]{4}$", "next_format": "KT-%04d", "reserved": ["KT-0000"]}
  },
  "default_namespace": "employee",
  "business_namespaces": {"overall": "teikoku"},
  "members": [
    {
      "ids": {"employee": "TEST0001", "teikoku": "KT-9001"},
      "name": "テスト秘書",
      "aliases": ["secretary"],
      "kind": "bot",
      "usual_businesses": ["karte"]
    }
  ]
}
```

`member` には `teikoku:KT-9001`、`KT-9001`、`テスト秘書`、`secretary` のいずれも指定できる。保存時には、その事業で使うIDと表示名を残す。事業で使うIDがなければ既定の種類のIDを選ぶ。それもなければ種類名の順で選ぶ。どちらの場合も履歴に `missing_id` が付く。

名簿にない名前でも記録できる。申告された名前と `unknown_member` を残す。普段の事業を名簿に登録してあり、その範囲から外れる場合は `outside_usual` が付く。名簿ファイルがなければ空の名簿として扱い、社員IDと帝国IDの設定が使える。

共有トークンを持つBotは、他のメンバーの名前も申告できる。履歴の `self_declared` は本人確認をしていない印。記録の `proposed_by` は提案者、`owner` は実行する担当者、`decider` は決定者を示す。決定者には決定ログ設定の確認担当者名を使い、設定が空なら既定の名前を使う。

[メンバー名簿の形式](../schemas/decision-log/v0.2/members.schema.json) · [決定の形式](../schemas/decision-log/v0.2/record.schema.json)

## Botごとにトークンを分ける

`KARTE_DATA_DIR` に対象ワークスペースを指定して、端末で実行する。

```sh
karte-mcp --issue-decision-token agent:grok:teikoku
karte-mcp --revoke-decision-token agent:grok:teikoku
```

発行したトークンは発行時に一度だけ表示される。同じIDで発行し直すと、前のトークンは使えなくなる。取り消しは指定したIDだけに効く。名前の先頭は半角の小文字か数字で、2文字目からは `_` も使える。名前は32文字まで。

名簿の該当メンバーに `"agents": ["agent:grok:teikoku"]` を追加すると、日報と決定の記録、更新、提案で `member` を省ける。指定した場合は、名簿で同じ人を指している必要がある。違う人や名簿にない名前は `member_mismatch` で受け付けない。同じ接続元IDは名簿の1人だけに登録できる。確認できたときは履歴に `verified`、日報に `self_declared: false` が付く。人が提案者を訂正したときは、その変更を履歴に残す。共有トークンや名簿と結びついていないトークンでは、これまでどおり自己申告になる。

Grok Botが見られる決定は、全員が同じ `agent:grok` の公開先タグで判定する。権限も通常は `agent:grok` の設定を使う。`policy.json` の `actors` に専用のIDを追加したときは、そのIDの設定を使う。変更履歴と監査には、実際に使ったBotの接続元IDが残る。

## MCP から記録する

ワークスペースのContext Policyで、記録を許すAIに `record` を付ける。対象事業と `internal` までの読み取りを許可し、検索と履歴を使う場合は `search` と `read` も付ける。決定専用モードと `--shared-context` の両方で使える。
[接続手順](CHATGPT_GROK_KARTE_MCP_QUICKSTART.md)

| ツール | 動作 |
| --- | --- |
| `karte_record_decision` | `business`、`title`、`content`、`date` と出典を渡す。名簿と結びついていないトークンでは `member` も渡す。状態の初期値は `decided`。担当者を省くと提案者が担当する。参加者と関連文書も指定できる。 |
| `karte_update_decision` | 決定ID、現在のファイルの `base_sha256` を渡す。名簿と結びついていないトークンでは `member` も渡す。`edit` で編集、`withdraw` で撤回する。v0.1 は撤回できる。 |
| `karte_decision_history` | `read` 権限で見える決定の概要、ファイルの `sha256`、置換のつながり、変更履歴を返す。 |

出典は1件以上必要。出典ごとにHTTPS URLとSHA-256を渡す。関連文書には文書IDかHTTPS URLを使う。決定を置き換えるときは、新しい記録に `supersedes` と置換元の `base_sha256` を渡す。置換済みの決定は編集できない。編集と置換で版がずれたら `conflict` が返る。対象が見える場合はファイルの現在の `sha256` も返る。更新には記録、更新、変更履歴の応答にあるファイルのハッシュを使う。撤回済みの v0.2 は編集で状態を変更できる。

`request_id` は呼び出し元の接続名ごとに管理する。同じIDと引数で再試行すると、現在のポリシーの範囲で前回の結果を返す。担当者と違うメンバーが編集、撤回、置換すると `other_owner` が付く。承認済みの決定を編集、撤回、置換すると `overrode_approved` が付く。

検索の `tags` に `approval:unapproved` や `member:employee:TEST0001` を指定できる。件名、担当者、提案者、承認の状態は検索と読み取りの本文に入る。ワークスペース内に限る公開ルールが適用された記録には `workspace_private` が付き、AIからは読めない。

## 雫さんが端末で確認する

`KARTE_DATA_DIR` に対象ワークスペースを明示する。確認にはローカル利用者の `review` 権限と、決定ログ設定の `decider` が必要。承認や却下は端末のCLIで行う。MCPにはこれらの操作がない。

```powershell
karte-mcp --next-member-id teikoku
karte-mcp --list-unapproved --business karte
karte-mcp --approve-decision $FirstId $SecondId
karte-mcp --reject-decision $DecisionId --note '合成資料を確認'
karte-mcp --revoke-approval $DecisionId
karte-mcp --set-decision-member $DecisionId TEST0001
```

- `--next-member-id` は、`next_format` がある種類で1から順に空き番号を探す。表示した番号は予約されない。名簿の `reserved` にあるIDは飛ばす。
- 帝国IDは `KT-0000` を雫さん（person）に使い、Botは `KT-0001` から振る。`teikoku` の `reserved` に `KT-0000` を入れておくと、自動で選ばれない。実際の割り当て順は雫さんと決める（未定）。
- `--list-unapproved` は有効な未承認の決定を作成日時の新しい順に並べる。最新の履歴にある印も返す。
- 承認は確認したことを記録する。承認済みの決定を編集すると、また未承認になる。承認がなくても決定は有効。
- 却下すると、理由とともに `rejected` が付き、決定は撤回される。承認を取り消すと承認欄は未承認に戻る。
- `--set-decision-member` は提案者を訂正する。担当者や決定IDは維持する。`--set-decision-bot` も同じ操作。

## 変更履歴とHTTPのメタ情報

変更履歴は `.mdsys/decision-log/history/<decision_id>.jsonl` に追記する。変更者、日時、変更前後のハッシュ、注意点を1行に残す。1件あたり4 MiBに達すると、履歴を必要とする変更を受け付けなくなる。履歴は端末内に保存し、自動Gitコミットや書き出しの対象から外す。

`--agent-http` に `--log-request-meta` を加えると、認証済みリクエストの時刻、ヘッダーの名前、MCPメソッド、ツール名を `.mdsys/context/v1/request-meta.jsonl` に記録する。初期化時はクライアントの名前とバージョンも各128文字まで記録する。ヘッダーの値とツール引数は保存しない。1 MiBが上限。指定を外すと記録を止める。
