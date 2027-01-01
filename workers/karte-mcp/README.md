# Karte MCP Worker（M2）

共有ドライブの `M1-test` にある合成 Markdown を D1 に取り込みます。認証した agent は `POST /mcp` で次の道具を使えます。

| 道具 | 用途 |
| --- | --- |
| `karte_search` | policy が許す文書を探す |
| `karte_read` | policy が許す文書を ID で読む |
| `karte_write_report` | トークンに結びついたメンバーの日報を書く |
| `karte_write_note` | トークンに結びついたメンバーのメモを書く |
| `karte_edit` | 自分のノートや日報の一部を直す |
| `karte_history` | 文書の変更履歴を読む |
| `karte_supersede` | 自分のノートや日報に古くなった印を付ける |
| `karte_preview_instagram` | Museから写真・本文・ハッシュタグを受け取り，投稿プレビューをPNGで返す |

書き込みには policy の `write` と，`KT-0004` の形の `member_id` が必要です。トークンに結びついた ID があれば，同じ ID を指定します。共用トークンでは自己申告になり，監査と文書の `self_declared` に残ります。D1 に名簿がある場合は，名簿にある ID だけが書けます。既存の文書を更新するときは，現在の `sha256` を `base_sha256` に指定し，何をなぜ変えたかを `change_summary` に書きます（500文字まで。作成時は任意です）。最新の変更理由は frontmatter に保存します。

本文は今の状態に書き直します。「決まったこと」と「まだ決まっていないこと」を見出しで分け，短く平易な言葉で書きます。古い内容は消し，日付つきの節や変更の経緯を本文に足さないでください。小さな直しには `karte_edit` を使ってください。古くなったノートは消さず、`karte_supersede` で印を付けてください。

- `src/drive/` はサービスアカウントで Drive を読み書きします。同期と書き込みは `DriveAccess` を通して Drive に接続します。
- `src/sync/` は1分ごとの cron で取り込みを進めます。最初と7日ごとに全体を調べ、ふだんは Drive の変更を1ページずつ読みます。
- `DB` は文書、索引、トークンのハッシュ、policy、同期の状態を持ちます。`AUDIT` は検索，読み取り，書き込みの記録を持ちます。

Worker の書き込み引数は `member_id` です。Go 版の日報では `member` を使います。

## Museで投稿プレビューを作る

`read` があるMuseのKarte接続で，JPEG・PNG・WebPの写真1枚と `caption`，任意の `tags` を指定します．`karte_preview_instagram` には写真を704 KiB以下の `image_data`（base64 data URL）として渡します．結果の `image` はPNGです．描画にはCloudflare Browser Runを使います．カードはその場で返し，Karteへの保存やInstagramへの投稿は行いません．

コネクタから写真ファイルを送れる場合は，同じKarteのBearer認証で `POST /api/post-preview` に `multipart/form-data` を送ると，PNGファイルを受け取れます．`image` は5 MiB以下のファイル，`caption` は本文，`tags` は任意のJSON文字列配列（例 `["散歩","風景"]`）です．本文とタグは合計2,200文字までです．

## ノートや日報の一部を直す

`karte_edit` には `member_id`、`doc_id`（例 `note-KT-9001:meeting`、`report-KT-9001-2028-02-29`）、現在の `base_sha256`、`change_summary` を渡します。直し方はどちらか一つです。

- `replace_section` の `heading` に `## 決まったこと` のような見出し行をそのまま指定し、`content` に新しい節の本文を書きます。見出し行は残り、同じ高さかそれより上の見出しの手前までを直します。
- `replace_text` の `old` に本文に一度だけ出る文字列、`new` に置き換える文字列を指定します。消すときは `new` に空文字列を指定します。

一致が0件なら `edit_no_match`、複数なら `edit_ambiguous` が返ります。`conflict` のときは `karte_read` で今の本文と SHA-256 を確かめてからやり直します。タイトル、公開範囲、タグ、作成日時、著者はそのままです。成功すると `action: "edited"` と新しい SHA-256 が返ります。

## 変更履歴を読む

`karte_history` に `doc_id` を渡すと、版番号、SHA-256、日時、メンバー ID、変更理由が `results` に新しい順で入ります。`limit` は1〜50で、既定は20です。`version` を指定すると、`revision` の `content` に frontmatter つきの全文が入ります。履歴のない文書の一覧は `no_history`、指定した版がない場合は `version_not_found` を返します。現在の文書を読める人だけが履歴を読めます。

MCP から書き込みや編集をすると、その版を検索索引と同じ D1 バッチで保存します。各文書の最新50版を残します。履歴の記録を始める前からある文書は、MCP で初めて更新するときに元のファイルを第1版として保存します。各版の Markdown は最大512 KiBです。`AUDIT` に本文や変更理由は入りません。Drive への書き込み後に D1 バッチが失敗した場合、Drive に新しい本文が残ることがあります。Drive からの同期は索引を更新します。

## 古くなった文書に印を付ける

`karte_supersede` には `member_id`、自分のノートか日報の `doc_id`、現在の `base_sha256`、`change_summary`、置き換え先の `superseded_by` を渡します。置き換え先は、現在の policy で読める文書を指定してください。自分自身や、すでに古くなった文書は指定できません。印を戻すときは、`superseded_by` を省き、`undo: true` を指定します。

印を付けた文書は通常の `karte_search` に出ません。`include_superseded: true` を渡すと検索にも出ます。`karte_read` では ID で読めます。印が付いた文書には `status` と `superseded_by` が付きます。MCP で文書そのものを消す道具はまだありません。消すのはしずくか司書 bot だけです。

履歴と古くなった印には、`DB` のマイグレーション `0012_doc_history.sql` が必要です。既存の文書の状態は既定で `active` です。main にマージすると CI が本番の D1 に適用するので、しずくの確認を待ってからマージしてください。

## ブラウザ版

MCP と同じ Worker に置くことで，同じ D1 と検索を使い，今の CI でまとめて公開できます．設定は [Google ログインの手順](../../architecture/KARTE_WEB_GOOGLE_LOGIN.md) を参照してください．
文書画面の「印刷」を押すと、題名・更新日などの情報と本文を印刷できます。

## ChatGPT からつなぐ

GitHub の公開用環境 `karte-mcp-production` で Environment variable `KARTE_MCP_OAUTH=on` と Environment secret `KARTE_MCP_OAUTH_ALLOWED_EMAILS` を設定します。許可する Google Workspace のメールアドレスをカンマ区切りで指定してください。Google がメールアドレスと所属ドメインを確認できた人だけが、機密（`confidential`）までの文書を検索・閲覧できます。一覧が空なら接続は無効です。

Worker を直接設定する場合は `MCP_OAUTH` と `MCP_OAUTH_ALLOWED_EMAILS` を使います。公開先は `KARTE_CUSTOM_DOMAIN=karte.hacksick.com`（Worker の `WEB_HOST`）です。ブラウザ版の `GOOGLE_OAUTH_CLIENT_ID`、`GOOGLE_OAUTH_CLIENT_SECRET`、`WEB_SESSION_SECRET` と、登録済みの `https://karte.hacksick.com/auth/callback` をそのまま使います。公開処理で `karte-docs` の D1 にマイグレーションが適用されます。

ChatGPT の開発者モードでアプリを追加し、URL に `https://karte.hacksick.com/mcp` を入力して OAuth を選びます。公開のクライアント登録は Worker 全体で毎分60件までです。制限に達すると `429` と `Retry-After` が返ります。

ChatGPT や Claude の OAuth 接続で日報やメモを書けるようにする場合は，`KTO-0001` から始まる OAuth 用メンバー ID を名簿に加え，Google が確認したメールアドレスに結びます．そのメールアドレスで接続し，`karte.read karte.write` を指定して同意すると書き込みが有効になります．変更した割り当てを使う場合は再認可します．

```sh
node scripts/put-oauth-member.mjs reader@example.test KTO-0001 --apply
node scripts/put-oauth-member.mjs reader@example.test --remove --apply
```

`--remove` で ChatGPT や Claude の既存トークンの書き込み権限を取り消せます．Muse の固定トークンで使うメンバー ID は，トークン発行時の `--member` で指定します．

## Claude からつなぐ

1. Claude の「カスタマイズ → コネクタ」でカスタムコネクタを追加します。名前に「Karte」、URL に `https://karte.hacksick.com/mcp` を入力します。招待制βでは、案内されたチーム専用の URL を使ってください。
2. 認証方法を聞かれたら「OAuth」、クライアントの登録方法は「自動登録（DCR）」を選びます。クライアント ID とシークレットの入力は不要です。
3. 追加したコネクタの「接続」を押します。Karte の同意画面に「Claude」と表示されたら、招待された Google Workspace アカウントでログインします。

Team または Enterprise で追加メニューが見つからない場合は、組織の管理者に追加を依頼してください。[Claude のカスタムコネクタの手順](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

## Mac 版 Gemini からつなぐ

1. Gemini の「Customise → Connectors → Custom」で `https://karte.hacksick.com/mcp` を入力し，「Copy redirect URL」で Gemini が表示するコールバックを控えます．
2. D1 のマイグレーションを適用した後で，OAuth の許可一覧に入っている Google Workspace アカウントと `KTG-0001` から始まるメンバー ID を指定して登録します．出力先は Git の管理外に置きます．

   ```sh
   node scripts/register-gemini-oauth.mjs reader@example.test KTG-0001 "$GEMINI_REDIRECT_URL" /private/tmp/karte-gemini-credentials.json --apply
   node scripts/put-actor-policy.mjs agent:gemini:ktg-0001 /path/to/read-only-grant.json --apply
   ```

3. Gemini の詳細設定で出力されたクライアント ID とシークレットを入力し，Karte の同意画面で手順 2 の Google Workspace アカウントを選びます．登録後は出力ファイルを削除できます．

読み取りの範囲には `agent:gemini:ktg-0001` の policy が使われます．書き込むには，同じ policy に `write` と `agents` プロジェクトを許可し，OAuth の同意で `karte.read karte.write` を要求します．書き込み時は `KTG-0001` を指定します．接続を取り消す場合は `DELETE FROM oauth_clients WHERE gemini_member_id = 'KTG-0001';` でそのクライアントと発行済みトークンを無効にできます．

## Gemini CLI からつなぐ

Gemini CLI の `mcpServers` に `httpUrl: "https://karte.hacksick.com/mcp"` と `Authorization: Bearer <Karteのトークン>` のヘッダーを設定します．KarteのトークンとGeminiのモデル認証情報は，それぞれローカルの認証情報として扱います．

```sh
node scripts/put-actor-policy.mjs agent:gemini:cli /path/to/read-only-grant.json --apply
node scripts/issue-token.mjs agent:gemini:cli --member KTG-0001 --apply
```

Gemini CLIの固定トークンは `KTG-0001` のようなメンバーIDに結び付けて発行します．書き込みを許可する場合は，名簿への登録と `agents` プロジェクトへの書き込みを含むpolicyが必要です．モデルの無料枠を使う場合は，その認証方式のデータ利用条件も確認してください．

## MCP の通信

`initialize` は `2025-11-25`，`2025-06-18`，`2025-03-26` に対応します．別のバージョンが提示された場合は `2025-11-25` を返すので，クライアントは対応していればそれを以降のリクエストに使います．

ブラウザー経由の `/mcp` は同一オリジンと `https://chatgpt.com`，`https://muse.ai`，`https://agent.meta.ai`，`https://gemini.google.com` を許可します．リクエストの認証には Bearer トークンが必要です．Cloudflare の本番設定では `karte.hacksick.com` の `POST /mcp` と `OPTIONS /mcp` に限定して Browser Integrity Check を無効にしています．

接続を取り消すときは、許可一覧から対象のメールアドレスを外して再公開し、`karte-docs` の D1 で次の SQL を実行します。例のアドレスは対象のアドレスに置き換えてください。発行済みのコード、アクセストークン、更新トークンがまとめて無効になります。

```sql
DELETE FROM oauth_grants WHERE email = 'reader@example.test';
```

## ローカルで試す

Node.js の LTS を使い、このディレクトリで実行します。テストはローカルの D1 と偽の Drive を使います。

```sh
npm ci
npm run typecheck
npm test
npx wrangler d1 migrations apply DB --local
npx wrangler d1 migrations apply AUDIT --local
npx wrangler dev
```

初期 policy ではすべての agent を拒否します。合成 policy の SQL は `node scripts/put-policy.mjs test/fixtures/workspace/.mdsys/context/v1/policy.json` で作れます。名簿の SQL は `node scripts/put-members.mjs KT-0001 KT-0002` で作れます。発行、取り消し、policy と名簿の設定スクリプトは既定で SQL を表示します。ローカルで使う場合は、表示された SQL を `npx wrangler d1 execute DB --local --command '<SQL>'` に渡します。

`node scripts/issue-token.mjs agent:grok:synthetic` はトークンを一度表示し、SQL にはハッシュだけを含めます。再発行すると以前のトークンは使えなくなります。`node scripts/revoke-token.mjs agent:grok:synthetic` は取り消しの SQL を出します。`--apply` を付けると設定済みのリモート D1 に SQL を適用します。

一つのアクターの権限を追加・更新する場合は，`node scripts/put-actor-policy.mjs agent:muse:smoke grant.json --apply` を使います．`grant.json` にはそのアクターの設定だけを入れます．たとえば `{"sensitivity_ceiling":"public","projects":["other"],"capabilities":["search","read"]}` です．同じポリシーのほかのアクターや設定を保持します．

同期の続きや失敗は `DB` で確認できます。

```sql
SELECT page_token, scanning, rebuild, generation, last_scan_at, failures, last_error
FROM sync_state;
SELECT path, code FROM sync_diagnostics ORDER BY path;
```

## Go 版の期待値を更新する

リポジトリのルートで実行します。Go 版は合成文書の更新時刻を固定して HTTP で問い合わせに答えます。Worker のテストは同じ文書を偽の Drive から同期し、同じ問い合わせの結果を比較します。

```sh
UPDATE_WORKER_GOLDEN=1 go test -run '^TestWorkerParity$' ./internal/contextcore/mcp
```

## 設定

本番への公開は GitHub Actions で行います。[手順書の9章](../../architecture/KARTE_MCP_CLOUDFLARE_M1_SETUP.md#9-github-actions-で公開する)を参照してください。

| 名前 | 用途 |
| --- | --- |
| `DB` | 文書と同期用の D1。マイグレーションは `migrations/` |
| `AUDIT` | 監査用の D1。マイグレーションは `migrations-audit/` |
| `DRIVE_ID` | 共有ドライブの ID |
| `DRIVE_ROOT_FOLDER_ID` | 共有ドライブにある `M1-test` フォルダの ID。このフォルダが `content/` に当たります |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Drive 用サービスアカウントの JSON を入れる Worker secret |
| `DRIVE_AUTH` | 未設定または `service_account` で今までどおりサービスアカウントを使う．`user_oauth` のときだけ，しずくの OAuth 更新トークンで同じ共有フォルダを触る |
| `GOOGLE_DRIVE_REFRESH_TOKEN` | `DRIVE_AUTH=user_oauth` のときだけ使う Worker secret |
| `GOOGLE_DRIVE_OAUTH_CLIENT_ID` | 更新トークンを出した Drive 用クライアントの ID．Worker secret |
| `GOOGLE_DRIVE_OAUTH_CLIENT_SECRET` | 同じクライアントの秘密．Worker secret |
| `KARTE_DRIVE_AUTH` | GitHub の環境変数．`service_account` または `user_oauth`．空なら設定を足さない |

Drive 用のクライアント設定が空の項目は，Web ログイン用の `GOOGLE_OAUTH_CLIENT_ID` または `GOOGLE_OAUTH_CLIENT_SECRET` を使います．
更新トークンは Worker secret に置きます．D1 の `drive_user_token` にアクセストークンを保存し，期限の60秒前まで使います．Drive が HTTP 401 を返したら，そのトークンを消し，次のリクエストで取り直します．

`wrangler secret put` で登録した secret は，通常の `wrangler deploy` で残ります．`--keep-vars` はダッシュボードで設定した通常の変数を残すためのフラグなので，この手順では不要です．[Wrangler の説明](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)

初回の設定と切り替えは，[M2 手順書の8章](../../architecture/KARTE_MCP_CLOUDFLARE_M2_CHECKLIST.md#8-サービスアカウントからしずくのログインに切り替える)を見てください．`node scripts/drive-oauth-setup.mjs --dry-run` では，Google で認可してアカウントを確かめたあと，登録する secret の名前だけを表示します．

### 招待制βの設定確認

`Karte MCP Beta Dry Run` は，変更をPRに出すと型チェックとテストを実行します．手動起動では，GitHubの `karte-mcp-beta` 環境に登録済みの一つのチームを指定し，Worker設定を生成してビルドします．台帳の照合とビルドには Cloudflare のトークンは不要です。承認付きの公開と招待の手順は [βの運用手順](../../architecture/KARTE_MCP_CLOSED_BETA.md) を参照してください。

- `CLOUDFLARE_ACCOUNT_ID` は対象アカウントのIDをGitHub Environmentの変数に設定します．
- `KARTE_BETA_TARGETS` は下の形式のJSONを環境シークレットに設定します．本番側の値は現在の本番設定から控えます．Driveの認証情報やトークンは，このJSONに入れずチームごとのWorker secretとして扱います．

```json
{
  "accountId": "00000000000000000000000000000000",
  "betaDomain": "beta.example.com",
  "saasZone": "example.com",
  "production": {
    "hostname": "karte.example.com",
    "docsDatabaseId": "10000000-1000-4000-8000-000000000001",
    "auditDatabaseId": "10000000-1000-4000-8000-000000000002",
    "drive": { "kind": "shared", "driveId": "prod-drive", "rootFolderId": "prod-root" }
  },
  "teams": {
    "alpha": {
      "customHost": "karte.example.org",
      "docsDatabaseId": "10000000-1000-4000-8000-000000000003",
      "auditDatabaseId": "10000000-1000-4000-8000-000000000004",
      "drive": { "kind": "my-drive", "rootFolderId": "alpha-root" },
      "allowedEmails": ["tester@example.com"]
    }
  }
}
```

共有ドライブを使うチームは `drive.kind` を `shared` にし，チーム専用の `driveId` を設定します．`alpha` のWorker名は `karte-mcp-beta-alpha`，D1名は `karte-mcp-beta-alpha-docs` と `karte-mcp-beta-alpha-audit` になります．検査は，台帳内のID重複を検出します．Cloudflare上のD1名とIDの照合，Driveフォルダの帰属・権限の検証，招待機能の本番確認はβの公開前に行います．

チーム独自のドメインを使う場合は、チームに `customHost`、台帳の先頭に Cloudflare for SaaS を使うゾーン名 `saasZone` を入れます。この例の接続先は `https://karte.example.org/mcp` で、Worker は `karte.example.org/*` を受けます。`customHost` を省くと、従来どおり `https://alpha.beta.example.com/mcp` を使います。

しずくは SaaS 用ゾーンで Cloudflare for SaaS を有効にし、フォールバック先を設定して `customHost` を追加します。お客さんにフォールバック先への CNAME（DNS のみ）を設定してもらい、ホスト名と証明書が両方とも `Active` になったことを確認します。Google OAuth に `https://<customHost>/auth/callback` を登録します。詳しくは [独自ドメインの運用手順](../../architecture/KARTE_MCP_CLOSED_BETA.md#チーム独自のドメインを使う) を参照してください。

Free・Pro・Business では100件まで含まれ、追加は1件0.10米ドルです。有効化には支払い情報が必要です。[Cloudflare の料金](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/) · [有効化の手順](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/enable/)

手元でも同じ環境変数を設定し，`workers/karte-mcp` で確認できます．

```sh
node scripts/beta-config.mjs alpha && \
  npx wrangler deploy --dry-run --config wrangler.beta.jsonc --outdir /tmp/karte-beta-build
```

生成された `wrangler.beta.jsonc` はGitの管理外です．

## Web の案内と個人ノート

未ログインで `/` を開くと，Karte の紹介ページを表示します．ログインの有無にかかわらず，`/about` でも紹介ページを開けます．AI の接続手順は `/guide` にあります．招待制βのチーム用 Worker では，未ログインの `/` にも接続ガイドを表示します．
`/guide` と `/connect` はログイン後も開けます．接続先は共有の `/mcp` です．

D1 に `0014_personal_workspaces.sql` を適用すると，`/onboarding` で個人 ID を選び，
`/@<id>` で自分のノートを作成，検索，編集，削除できます．
`PERSONAL_ALLOWED_EMAILS` には個人ノートだけを許可するメールアドレスをカンマ区切りで指定します．
本番の自動公開では `KARTE_PERSONAL_ALLOWED_EMAILS` シークレットに指定します．
ベータ版では対象チームの `personalEmails` にメールアドレスの配列を指定します．
`WEB_ALLOWED_EMAILS` または確認済みの `WEB_ALLOWED_DOMAINS` で許可された人は，個人と共有の両方を使えます．

次の段階では，個人の接続先 `/@<id>/mcp` と個人の Drive 同期を追加できます．
どちらも所有者を確認して個人ノートを扱い，共有の `/mcp` と共有の同期は引き続き使えます．
