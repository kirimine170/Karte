# Karte Context Protocol V1

## Purpose

Karte Context Protocolは，人間とEphyが同じPersonal Context Coreへsearch／read／propose／review／receiptを要求するためのversioned contractである．V1.0はsearch／read request-responseを追加し，既存Karte–Ephy proposal／receipt V1.1を互換維持する．

## Ownership

- Karteはcanonical document，`doc_id`，検索，読取，privacy，provenance，reviewed mutationを所有する．
- Ephyはrequestを発行し，返却されたcontextをuntrusted dataとして利用する．
- filesystem spoolはoffline transportであり，domain modelではない．将来のMCP facadeも同じserviceを呼ぶ．

## Layout

```text
KARTE_DATA_DIR/
  content/
  .mdsys/context/v1/
    requests/<request_id>.json
    responses/<request_id>.json
    processed/<request_id>.json
    policy.json
```

Clientはrequestを同一directoryのtemporary fileへ書き，flush後にrenameする．Karteはresponseを同じ方法で確定してからrequestを`processed`へ移す．response作成後に停止した場合，同じrequest hashのretryは既存responseを再利用する．異なるpayloadが同じ`request_id`を再利用した場合はprotocol conflictとして拒否し，既存responseを上書きしない．

## Operations

### search

`query.text`，`query.top_k`，scopeを受け，ranked resultを返す．各resultは`doc_id`，title，project，kind，tags，sensitivity，relative path，updated time，canonical SHA-256，snippet，score，provenanceを含む．V1 lexical scoreはprotocol contractではないため，将来のembedding providerへ差し替えられる．

### read

`doc_id`とscopeを受け，現在のcanonical Markdown bodyと同じmetadataを返す．pathだけをidentityとしてreadしない．hashが変わった場合，clientは新しいresultとして扱う．

### propose／review／receipt

既存[`KARTE_EPHY_OUTBOX.md`](KARTE_EPHY_OUTBOX.md) V1.1を利用する．search／read responseから直接canonical writeへ進まず，必ずproposalとhuman reviewを通す．

## Scope and privacy

Requestはactor，project allow-list，tag filter，sensitivity ceilingを宣言する．Karteはlocal policyとrequest scopeの積集合をeffective scopeとする．V1 default policyではEphyは`internal`まで利用でき，`confidential`／`restricted`は明示policyがない限り拒否する．denied documentはresult count，title，snippet，path，存在有無へ現れない．

frontmatterに`sensitivity`がない文書は`internal`として扱う．不明な値，missing／duplicate `doc_id`，malformed frontmatter，symlinkはindexから除外し，本文を含まないdiagnosticにする．

判定の正本は[ADR-0004](adr/ADR-0004-personal-context-privacy-provenance-policy.md)である．actor policyはcapability，project，横断tag，sensitivity，provenance typeを交差する．既定ではEphyが`search`／`read`／`propose`，local humanが`search`／`read`／`review`／`export`を持ち，`learn`は全actorでdefault denyとする．

scopeが限定されたactorへのreadは，denyされた`doc_id`と存在しない`doc_id`を同じ`status=denied`として返す．完全な可視性を持つhumanだけが確定的な`not_found`を受け取れる．append proposalはcanonical project／kind／sensitivityと一致しなければならず，append patchで`sensitivity`を変更できない．exportはcanonical relative pathだけを受け取り，policy判定時のcanonical SHA-256と再読込した本文を照合してKarte内でrenderする．

## Logging

auditは`.mdsys/context/v1/audit`へatomic JSONとして保存する．残せるのはaudit version，event ID，correlation hash，actor type，actor ID hash，operation，status，result count，error code，timestampである．Bot専用の接続元IDは `actor_id` にも保存する．query text，doc_id，snippet，title，path，document body，tag，person／organization名は保存しない．

## Failure model

- Karte未起動：client timeout．requestはretry可能．
- invalid request：`status=invalid`と安全なerror codeを返す．
- permission denied：`status=denied`．対象documentの存在を示さない．
- missing `doc_id`：`status=not_found`．permission deniedとUI文言を区別しすぎない．
- protocol mismatch：処理せず`unsupported_protocol`を返す．
- stale response／request ID reuse：clientがprotocol conflictとして拒否し，既存responseを維持する．

## Runtime data-root continuity

Ephy同梱版のlauncherは，選択した絶対`KARTE_DATA_DIR`を`Karte.app`隣接の`.karte-data-dir`へatomicに記録する．Karteの選択順は，明示`KARTE_DATA_DIR`，development workspace，`.karte-data-dir`，platform既定値である．この記録により，DockやFinderからKarteだけを再起動しても空の別保管庫へ切り替わらない．

保存先の既定値は，macOS では `~/Library/Application Support/Karte/karte_data`，Windows では `%LOCALAPPDATA%\Karte\karte_data`，Linux ではアプリの隣の `karte_data` である．

`.karte-data-dir`には単一行の絶対パスを記録する．Karteは従来の相対パスもアプリの隣を基準に読み取る．破損した記録から既存の絶対パスを一つに絞れた場合，Karteは起動時に記録を修復する．候補がなかったり複数あったりする場合は起動を中止する．記録された保存先や修復する記録ファイルがアプリの中や App Translocation の一時フォルダーにある場合は，既定の保存先へ進む．

Karteは起動後，現在のPIDを`KARTE_DATA_DIR/.mdsys/runtime/karte.pid`へatomicに公開し，正常終了時は自分がownerである場合だけ削除する．Ephy launcherは実行ファイルのpathだけでなく，期待するdata root内のPID markerと実process identityが一致するKarteだけを再利用する．同じbundleが別data rootで動作中の場合はそのprocessを流用せず，期待root用のinstanceを起動する．`karte.pid`はprocess discovery用のephemeral markerであり，document identity，lock，authorization，またはcanonical stateではない．

## MCP facade

KarteはMCP（Model Context Protocol）対応の読み取り専用STDIO接続を提供する．`karte-mcp`バイナリはSTDIOでJSON-RPC 2.0を話す．このfacadeは既存のcontextcore serviceとpolicyを使い，呼出しごとにpolicyとscope markerを再読込してから認可する．検索・読取と監査はcontextcoreと同じ保存形式を使う．

### 起動

```
KARTE_DATA_DIR=/absolute/path/to/dedicated-root karte-mcp [--check]
```

配布アーカイブには対象OS・CPU用の`karte-mcp`（Windowsは`karte-mcp.exe`）をKarteのアプリと並べて含める．macOS配布物ではappとMCP実行ファイルの両方を署名・検証する．`scripts/build_local_app.sh`でも`build/bin/karte-mcp`を作成する．Codexへ登録する場合は，専用rootを用意して次のように指定する．

```toml
[mcp_servers.karte]
command = "/absolute/path/to/karte-mcp"
env = { KARTE_DATA_DIR = "/absolute/path/to/dedicated-root" }
```

1フレームは改行を除くJSON入力が最大1 MiB．超過分は次の改行まで破棄し，次のフレームから処理を再開する．複数タグを指定した場合は全タグに一致する文書だけを返す．

`KARTE_DATA_DIR`が未設定，存在しない，`policy.json`がない，`mcp-scope.json`がない，scopeのactorがpolicyに存在しない，read capabilityが欠けている場合，`karte-mcp`は起動を拒否する．`--check`は環境を検証してexit 0/1を返すだけである．

### mcp-scope.json

`.mdsys/context/v1/mcp-scope.json`は，どのactorがこのdata rootをMCP経由で参照することを許可するかを宣言する．このマーカーがないrootはshared local-only rootであり，MCP facadeは接続を拒否する．

新しい空の専用rootに`.mdsys/context/v1`を作り，次の2ファイルを配置する．`policy.json`はproject `codex` の`internal`以下を検索・読取できるactorを定義する例である．既存rootのpolicyを上書きせず，許可するprojectと感度を実際の用途に合わせて選ぶ．

`.mdsys/context/v1/policy.json`：

```json
{
  "protocol_version": "1.0",
  "actors": {
    "codex": {
      "sensitivity_ceiling": "internal",
      "projects": ["codex"],
      "capabilities": ["search", "read"]
    }
  }
}
```

`.mdsys/context/v1/mcp-scope.json`：

```json
{
  "protocol_version": "1.0",
  "actor": "codex",
  "capabilities": ["search", "read"]
}
```

markerのactorはpolicyのactor名と一致させ，capabilitiesはこの順序の`["search", "read"]`を指定する．保存後に`KARTE_DATA_DIR=/absolute/path/to/dedicated-root /absolute/path/to/karte-mcp --check`で起動条件を確認する．

### 公開tools

- `karte_search`：`query`，`top_k`，`projects`，`tags`，`sensitivity`を受け取り，policy判定済み結果を返す．
- `karte_read`：`doc_id`を受け取り，canonical body，relative path，SHA-256，frontmatterを返す．

両toolとも`Actor.Type="tool"`，`Actor.ID=<scope actor>`でcontextcoreを呼び出すため，policyのactor policyがそのまま適用される．sensitivityが省略された場合，policyのceilingを使う．

### 非公開

STDIO接続はwrite，propose，export，learnを公開しない．auditはcontextcoreのaudit storeに同一形式で書かれる．

### Botが日報を書く

`--agent-http --shared-context` で接続し、Botの接続名に `write` 権限があると `karte_write_report` が使えます。
`.mdsys/context/v1/policy.json` の `actors` にある対象の設定へ、次のように `write` と `agents` を追加します。
既に許可している権限やプロジェクトは残してください。

```json
{
  "agent:grok": {
    "sensitivity_ceiling": "internal",
    "projects": ["agents"],
    "capabilities": ["search", "read", "write"]
  }
}
```

| 引数 | 内容 |
| --- | --- |
| `member` | 必須。決定ログ v0.2 の名簿にある名前、別名、ID。保存には帝国IDを優先し、なければ名簿の既定の種類のIDを使います。 |
| `date` | 必須。日報の日付を `YYYY-MM-DD` で指定します。 |
| `content` | 必須。Markdown本文。UTF-8で256 KiBまで。先頭にメタ情報の区切りを付けると拒否されます。 |
| `title` | 省くと「表示名 の日報 YYYY-MM-DD」になります。 |
| `sensitivity` | `public` または `internal`。省くと `internal`。接続元に許可された範囲で指定します。 |
| `tags` | 追加するタグ。16個まで。`report` と `daily` はKarteが付けます。 |
| `base_sha256` | 更新に必須。今の日報の `sha256` を指定します。新しく書くときは省きます。 |

日報は `content/agents/<メンバーID>/reports/<日付>.md` に、メンバーと日付ごとに1件保存されます。
Karteは申告されたメンバー名と接続元の両方を記録します。申告された名前の本人確認は行いません。
成功時は `status`、`doc_id`、`relative_path`、`sha256`、`action`（`created` または `updated`）を返します。
対象の日報への書き込みが許可されていて、既存ファイルと版が合わない場合は `conflict` と現在の `sha256` を返します。
`agents` の検索と読み取りが許可されていれば、保存した日報を検索し、`doc_id` で読めます。

## Compatibility

Contract正本は`schemas/karte-context/v1`に置く．Karte側を先にmergeし，ephy-runtimeのbyte-for-byte fixture checkを後続で更新する．V1内のoptional field追加はreaderがunknown fieldを拒否するため，schema versionを上げずに行わない．
