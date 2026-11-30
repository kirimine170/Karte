# Grok Bot に Karte の作業フォルダを共有する

## 1. Windows の起動用ファイルを更新する

いまの起動用フォルダを PowerShell で開き、登録済みのタスクを止めます。

```powershell
.\Manage-Karte-Synthetic-Startup.ps1 -Action Stop
```

今回の版の Windows 用成果物から `karte-mcp.exe` を取り出します。ソースから用意する場合は、今回の版のリポジトリのルートで `go build -o karte-mcp.exe ./cmd/karte-mcp` を実行します。

起動用フォルダの実行ファイルを新しいものに入れ替えます。`karte-mcp-ea4b9b2.exe` がある環境ではその名前が優先されるので、新しい実行ファイルをその名前で上書きします。それ以外は `karte-mcp.exe` を上書きします。同じ版の `Karte-Synthetic-Startup.psm1`、`Start-Karte-Synthetic-Grok.ps1`、`Manage-Karte-Synthetic-Startup.ps1`、`New-Karte-Agent-Tokens.ps1` も同じフォルダに置きます。既存のタスク登録を使うため、起動用フォルダの場所はそのままにします。

## 2. 共有する作業フォルダを決める

Karte でふだん使っている作業フォルダの絶対パスを確認します。例では `C:\Karte\Workspace` を使います。Bot に見せてよいプロジェクトだけを挙げます。機密資料は `confidential` または `restricted` に設定し、共有前に分類を確かめます。

作業フォルダ内の `.mdsys/context/v1/policy.json` を UTF-8 で保存します。すでに設定があれば、必要な項目を既存の JSON に加えます。下の `karte` は実際に共有するプロジェクト名に置き換えます。日報用に `agents` も含めます。個別の接続元に `actors` の設定がある場合はそちらが優先されるので、その範囲も確かめます。

```json
{
  "protocol_version": "1.0",
  "actors": {
    "agent:grok": {
      "capabilities": ["search", "read", "write", "record"],
      "sensitivity_ceiling": "internal",
      "projects": ["karte", "agents"],
      "provenance_types": ["canonical"]
    }
  }
}
```

## 3. しずくと Bot を名簿に登録する

同じ作業フォルダ内の `.mdsys/decision-members.json` を UTF-8 で保存します。すでに名簿があれば、登録済みの人や ID の種類を残して追記します。帝国 ID の `KT-0000` はしずくに使い、`teikoku` の `reserved` に入れます。Bot は `KT-0001` からです。割り当て順はしずくが決めてかまいません。それぞれの `agents` には、その Bot が使う接続元 ID を入れます。

```json
{
  "schema_version": "0.2",
  "id_namespaces": {
    "teikoku": {
      "label": "帝国ID",
      "pattern": "^KT-[0-9]{4}$",
      "next_format": "KT-%04d",
      "reserved": ["KT-0000"]
    }
  },
  "default_namespace": "teikoku",
  "members": [
    {"ids": {"teikoku": "KT-0000"}, "name": "しずく", "kind": "person"},
    {"ids": {"teikoku": "KT-0001"}, "name": "霧峰帝国", "kind": "bot", "agents": ["agent:grok:teikoku"]},
    {"ids": {"teikoku": "KT-0002"}, "name": "霧峰帝国立研究所", "kind": "bot", "agents": ["agent:grok:lab"]},
    {"ids": {"teikoku": "KT-0003"}, "name": "HackSick", "kind": "bot", "agents": ["agent:grok:hacksick"]},
    {"ids": {"teikoku": "KT-0004"}, "name": "霧峰帝国開発室", "kind": "bot", "agents": ["agent:grok:dev"]}
  ]
}
```

次のコマンドで、共有ポリシーと名簿を確認します。別にポートを設定している端末では `8791` を `private-startup/runtime-ports.json` の `GrokHTTP` の値に替えます。`--check` はサーバーを起動せず、トークンも使いません。`--next-member-id teikoku` は空いている番号を表示します。表示した番号を使うときは名簿に登録します。

```powershell
$karte = '.\karte-mcp.exe'
if (Test-Path '.\karte-mcp-ea4b9b2.exe') { $karte = '.\karte-mcp-ea4b9b2.exe' }
$oldRoot = $env:KARTE_DATA_DIR
try {
    $env:KARTE_DATA_DIR = 'C:\Karte\Workspace'
    & $karte --check --agent-http 127.0.0.1:8791 --shared-context
    if ($LASTEXITCODE -ne 0) { throw '共有ポリシーを確認してください。' }
    & $karte --next-member-id teikoku
    if ($LASTEXITCODE -ne 0) { throw 'メンバー名簿を確認してください。' }
} finally {
    $env:KARTE_DATA_DIR = $oldRoot
}
```

## 4. 作業フォルダを切り替え、トークンを発行する

起動用フォルダの PowerShell で実行します。作業フォルダを先に保存すると、トークンもその作業フォルダ用に発行されます。

```powershell
.\Manage-Karte-Synthetic-Startup.ps1 -SetWorkspace 'C:\Karte\Workspace'
.\New-Karte-Agent-Tokens.ps1 -Id agent:grok:teikoku,agent:grok:lab,agent:grok:hacksick,agent:grok:dev
```

1件ずつ表示されます。対応する Grok Bot のコネクタ設定で、固定の MCP URL と、表示された `Bearer agent:grok:teikoku.<ここにトークン>` の形式の認証値を設定します。欄の名前が Authorization なら `Bearer ` から入力します。保存したら PowerShell で Enter を押して次に進みます。トークンをチャット、ファイル、シェルのコマンド欄に貼らないでください。コピーして入力する場合は、先に Windows のクリップボードの履歴と同期をオフにし、入力後にクリップボードを消してください。設定が終わったら端末のウィンドウを閉じてください。同じ ID で発行し直すと、前のトークンは使えなくなります。

コネクタを Bot ごとに分けられない場合は、`.\Start-Karte-Synthetic-Grok.ps1 -TokenOnly` で共有の `agent:grok` トークンを発行できます。その場合、日報の書き手は Bot の自己申告になります。各 Bot に名簿の自分の ID を `member` として指定するよう伝えます。

```powershell
.\Manage-Karte-Synthetic-Startup.ps1 -Action Start
.\Manage-Karte-Synthetic-Startup.ps1 -Action Check -WaitSeconds 60
```

タスクをすでに動かしているときに切り替えた場合は、`-Action Restart` で設定を読み直します。固定 URL と Cloudflare のトンネルはそのまま使えます。作業フォルダの切り替えが効くのは Grok 側です。

## 5. 日報で確かめる

1. 各 Bot に `karte_write_report` で日報を1件ずつ書いてもらいます。試す日付には、その Bot の日報がまだない日を選びます。
2. `content/agents/KT-0001/reports/` のように、各 Bot の名簿 ID のフォルダに日報が入り、Karte で開けることを確かめます。専用トークンを使った日報は `self_declared: false` になります。
3. `.mdsys/context/v1/audit/` にある監査記録で、`operation` が `write`、`status` が `ok` の記録を見ます。専用コネクタごとに `actor_id` が `agent:grok:teikoku` などの接続元 ID に分かれていれば確認完了です。

## 6. 合成データに戻す

本番のトークンを取り消すときは、本番の作業フォルダを選んだまま、取り消す接続元ごとに `-Revoke` を実行します。共有トークンも発行していた場合は `-Revoke agent:grok` も実行します。

```powershell
.\Manage-Karte-Synthetic-Startup.ps1 -Action Stop
.\New-Karte-Agent-Tokens.ps1 -Revoke agent:grok:teikoku
.\New-Karte-Agent-Tokens.ps1 -Revoke agent:grok:lab
.\New-Karte-Agent-Tokens.ps1 -Revoke agent:grok:hacksick
.\New-Karte-Agent-Tokens.ps1 -Revoke agent:grok:dev
.\Manage-Karte-Synthetic-Startup.ps1 -UseSyntheticWorkspace
.\Manage-Karte-Synthetic-Startup.ps1 -Action Start
```

Grok のコネクタ設定も合成データ用のトークンに戻します。必要なら `-TokenOnly` で合成データ用の共有トークンを発行します。
