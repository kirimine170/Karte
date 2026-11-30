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

## Mac で使う

### コマンドを用意する

Python 3.9 以降と、この版のソース一式を用意します。下のコマンドはリポジトリのルートで実行します。Mac 用の `karte-mcp` が配布されていれば、CPU に合う実行ファイルをリポジトリのルートに置きます。Go でビルドする場合は、次のコマンドを使います。

```sh
go build -o ./karte-mcp ./cmd/karte-mcp
sh scripts/macos/karte-sharing self-test
```

別の場所に実行ファイルを置いた場合は、`KARTE_MCP` にその絶対パスを指定します。自動起動を登録するときは、その時点の実行ファイルの場所を記録します。登録した後はソース一式と実行ファイルを同じ場所に置いておきます。

必要なら `chmod +x scripts/macos/karte-sharing scripts/linux/karte-sharing` で直接実行できるようにできます。

自己テストでは、一時フォルダに試験用のデータをコピーして、初期化、機能の一覧、検索、日報の保存、トークンの取り消しを確かめます。

### 作業フォルダを決める

初期設定と `use-synthetic` では、Mac と Ubuntu のどちらでも `scripts/unix/testdata/synthetic-workspace` の合成データを使います。まずこのデータで接続を試せます。

```sh
sh scripts/macos/karte-sharing status
sh scripts/macos/karte-sharing start
```

`start` は端末で動き続けます。終了するには Ctrl+C を押します。本番の作業フォルダを使う前に、上の手順 2 と 3 を参考に共有ポリシーと名簿を用意します。次の例のパスは実際の絶対パスに替えます。

```sh
sh scripts/macos/karte-sharing set-workspace "$HOME/Documents/Karte"
sh scripts/macos/karte-sharing status
```

設定は `~/.config/karte/sharing.json` に保存します。`XDG_CONFIG_HOME` を指定している場合は、そこにある `karte/sharing.json` を使います。共有ポリシーがない場合や検証に失敗した場合は起動を止めます。通常は `127.0.0.1:8791` を使います。ポートを変えるときは `set-port 18791` のように指定し、Cloudflare の転送先も同じ番号に変えます。設定を変えた後は起動し直します。

### トークンを発行する

```sh
sh scripts/macos/karte-sharing issue-tokens agent:grok:teikoku agent:grok:lab agent:grok:hacksick agent:grok:dev
```

トークンは端末に一件ずつ表示されます。コネクタの Authorization 欄に `Bearer agent:grok:teikoku.<ここにトークン>` の形式で入れ、Enter を押して画面を消します。コマンド欄やチャットに貼らず、入力後にクリップボードを消して端末を閉じます。発行のスクリプトは Keychain に書き込みません。Mac にも残しておきたい場合は、キーチェーンアクセスの画面からサービス名 `Karte agent token`、アカウント名を接続元 ID として、トークン部分をパスワード欄に手入力します。同じ ID で発行し直すと、前のトークンは使えなくなります。

### ログイン時に起動する

端末で `start` を実行中なら Ctrl+C で止めてから登録します。管理者権限は不要です。

```sh
sh scripts/macos/karte-sharing install-autostart
sh scripts/macos/karte-sharing status
```

登録するとすぐに起動し、次のログイン時にも起動します。設定を変えた後は同じオプションで `install-autostart` をもう一度実行します。登録を外すときは `uninstall-autostart` を使います。ログは `~/Library/Logs/Karte/` にあります。

### Cloudflare で Bot から接続する

Cloudflare で管理しているドメインと `cloudflared` を用意します。例の `karte.example.com` は自分のホスト名に替えます。

```sh
cloudflared tunnel login
cloudflared tunnel create karte-sharing
cloudflared tunnel route dns karte-sharing karte.example.com
```

`~/.cloudflared/config.yml` を作ります。トンネルの ID と資格情報ファイルの絶対パスは `create` の結果を使います。資格情報ファイルと `cert.pem` は `~/.cloudflared` に置き、リポジトリや Karte の共有設定に入れません。Cloudflare の手順も参照できます。[名前付きトンネルの作り方](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/)・[設定ファイルの書き方](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/)

```yaml
tunnel: "<トンネルのID>"
credentials-file: "/Users/<ユーザー名>/.cloudflared/<トンネルのID>.json"
ingress:
  - hostname: karte.example.com
    path: "^/mcp$"
    service: http://127.0.0.1:8791
  - service: http_status:404
```

```sh
cloudflared tunnel --config "$HOME/.cloudflared/config.yml" ingress validate
sh scripts/macos/karte-sharing install-autostart --with-tunnel
sh scripts/macos/karte-sharing status
```

転送先のポートは Karte 専用にします。コネクタには `https://karte.example.com/mcp` と各 Bot の認証値を設定します。合成データで検索を試してから、本番では上の手順 5 に沿って日報を確かめます。起動や接続で困ったときは `mcp.log` と `tunnel.log` を確認します。

### 合成データに戻す

自動起動を外してから、本番の作業フォルダを選んだまま、本番で発行した ID を一件ずつ取り消します。

```sh
sh scripts/macos/karte-sharing uninstall-autostart
sh scripts/macos/karte-sharing revoke agent:grok:teikoku
sh scripts/macos/karte-sharing use-synthetic
```

キーチェーンアクセスに手入力した値も、必要に応じて削除します。合成データのトークンを発行し直してコネクタに入れます。ログイン時にも使う場合は、自動起動をもう一度登録します。公開 URL も廃止する場合は、Cloudflare 側で作った DNS レコードを削除します。

## Ubuntu で使う

同じソースと Python 3.9 以降を用意し、Ubuntu 用の実行ファイルを `go build -o ./karte-mcp ./cmd/karte-mcp` で作ります。Mac の手順にある `sh scripts/macos/karte-sharing` を `sh scripts/linux/karte-sharing` に読み替えます。設定ファイルは Mac と同じ場所にあり、ログは `~/.local/state/karte/` にあります。`XDG_STATE_HOME` を指定した場合はその下の `karte/` です。

- 自動起動にはログインユーザーの systemd を使います。`install-autostart` で登録し、`uninstall-autostart` で止めて登録を外します。Cloudflare も使う場合は `--with-tunnel` を付けます。上の設定例では `credentials-file` のパスを Ubuntu のホームに合わせます。
- `issue-tokens` は `secret-tool` があればログイン中のキーリングに保存します。「パスワードと鍵」などのキーリング管理画面で `Karte agent token` を開いて確認できます。キーリングへ接続できない場合は、キーリングを開くか `issue-tokens --display` で一件ずつ画面に表示します。
- `secret-tool` がない場合は、本人だけが読み書きできるファイルに保存し、そのパスを表示します。コネクタに入れた後、控えが不要ならそのファイルを削除します。保存せず画面に出すには `--display` を付けます。
- トークンを取り消すときは、発行した作業フォルダを選んだ状態で `revoke` を実行します。合成データへ戻す手順と自己テストは Mac と同じです。
