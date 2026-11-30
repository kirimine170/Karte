# 自分の Google Drive でフォルダ同期を試す

## 準備

1. テスト用の Google Cloud プロジェクトを用意し、Drive API、Picker API、Sheets API を有効にします。OAuth クライアントの種類は **Desktop app** を選び、JSON をリポジトリの外に保存します。
2. Google の同意画面で、組織内で試すときは **Internal** を選びます。**External / Testing** のときは、自分の Google アカウントをテストユーザーに追加します。この設定では、Drive の更新トークンは発行から7日で切れます。
3. **Data Access** に `https://www.googleapis.com/auth/drive.file` と `https://www.googleapis.com/auth/drive.readonly` を追加します。前者は保存と Picker、後者は選んだ Karte フォルダの検索とダウンロードに使います。Google の同意画面では Drive 全体の読み取り権限を求めます。クラウド側の画面や権限の詳しい説明は、[OAuth の検証メモ](GOOGLE_DRIVE_OAUTH_PROTOTYPE.md#配布元でのgoogle-cloudの設定)と[Google の OAuth ガイド](https://developers.google.com/identity/protocols/oauth2)にあります。
4. テスト用の作業フォルダを作ります。OAuth クライアント JSON の中身やトークンは、画面共有やチャットに出さないでください。

## 起動

PR の **Desktop Build** から自分の OS 用の成果物を取り出すか、このブランチをチェックアウトしてリポジトリのルートで `wails dev` を使います。Windows PowerShell では、起動するのと同じウィンドウで環境変数を設定します。

```powershell
$env:KARTE_GOOGLE_OAUTH_CLIENT_FILE = 'C:\test\desktop-client.json'
$env:KARTE_DATA_DIR = 'C:\test\karte-drive-data'
$env:KARTE_GOOGLE_DRIVE_REMEMBER = '1'

# 展開した成果物から起動する例
& 'C:\test\karte\karte.exe'

# ソースから試す場合は、上の起動コマンドの代わりにこちらを実行
# wails dev
```

`KARTE_GOOGLE_DRIVE_REMEMBER=1` は Windows と macOS で更新トークンを OS に保管し、終了時に動いていた同期を次の起動で再開するための設定です。外すと接続は起動中のメモリに保存され、再起動後は再接続が必要です。

決定ログの Drive 同期は別の機能です。Google 側で必要な権限が許可されていれば同じ Desktop app クライアントを両方に使えます。決定ログにはその JSON の `client_id` と `client_secret` を `KARTE_GOOGLE_CLIENT_ID` と `KARTE_GOOGLE_CLIENT_SECRET` で別に渡します。決定ログは `drive.appdata` などを使い、ログインと保存場所も別です。フォルダ同期だけを試すときは、この2つの変数は設定不要です。

## 試す順番

1. **Google Drive → 接続** でテスト用のアカウントに接続します。**新規Markdown** で `hello.md` を作り、**Driveに保存** を押します。**開く／再読み込み** で本文が戻ることを確かめます。
2. **Drive関係検索 → 読み取り権限で接続** を押し、同じアカウントで同意します。マイドライブ直下の **Karte** フォルダを選び、**フォルダ同期を開始** を押します。
3. Karte の外から、同じ Drive フォルダの中に `agents-inbox/demo/received.md` を `text/markdown` として作ります。次の同期（目安は約30秒）で、作業フォルダの `content/agents-inbox/demo/received.md` に本文が入ることを確かめます。
4. 同期の開始後に、作業フォルダに新しい Markdown を1件作ります。例えば `content/agents/demo/reports/2026-11-30.md` を作り、Drive の `Karte/agents/demo/reports/` に同じ本文が届くことを確かめます。詳しい対応形式とサイズは[フォルダ同期の説明](GOOGLE_DRIVE_OAUTH_PROTOTYPE.md#フォルダ同期)にあります。
5. 同期を動かしたまま Karte を閉じ、同じ環境変数で起動し直します。両方の接続が残り、再ログインせず同じフォルダの同期が動くか確かめます。
6. **Google Drive → 接続を解除** を押します。**Drive関係検索** の同期も停止することを確かめます。同じ設定で再起動し、両方の接続が消え、同期が再開しないことを確かめます。

## bot の受け箱として使う場合

Drive の `Karte/agents-inbox/<ID>/` に bot が Markdown を置きます。Google ドキュメント形式は取り込み対象外なので、Drive コネクタで拡張子を `.md`、MIME タイプを `text/markdown` にして作ります。同じ Drive アカウントを使う bot 同士では、フォルダ名や文書に書いた bot 名は自己申告です。

## 結果のチェック表

使った OS と PR のビルド番号またはコミットを添えて、各項目に「できた」「できなかった」「未確認」を書いてください。うまくいかないときは、止まった手順と画面に出た文を、メールアドレスなどを伏せて伝えてください。

| 確認すること | 結果 |
| --- | --- |
| 保存用と読み取り用の両方に接続できた | |
| Markdown を保存して再読み込みできた | |
| Drive の `.md` が `content/` に入った（かかった秒数も記入） | |
| 同期開始後の新しい日報が Drive に届いた | |
| 再起動後も接続が残り、同期が再開した | |
| 接続解除後は再起動しても接続と同期が戻らなかった | |
