# Karte MCP の招待制βを運用する

## しずくがやること

- テスターを選び、公開する前に合成データで接続と取り消しを試す。試せる状態になったらβの開始を決める。本番を公開するか、規約とプライバシーをどうするかはしずくが決める。
- Cloudflare にβ用ドメインを用意する。チームごとに `karte-mcp-beta-<team>-docs` と `karte-mcp-beta-<team>-audit` を作り、名前と ID を照合する。専用の Drive フォルダを作り、他チームと親子関係にもならないことを確認する。共有ドライブを使う場合はドライブごと分ける。
- GitHub の Environment `karte-mcp-beta` に必須レビュアーと `main` のみの公開ルールを設定する。環境変数 `CLOUDFLARE_ACCOUNT_ID` と環境シークレット `KARTE_BETA_TARGETS`、`CLOUDFLARE_API_TOKEN` を登録する。トークンにはβで使うアカウントとゾーンの Worker、ドメイン、D1 の操作権限を付ける。
- Google のログイン用 OAuth クライアントをチームごとに作る。コールバックは `https://alpha.beta.example.com/auth/callback` のようにチームのホストを指定する。Google の公開状態を「テスト中」にする場合はテストユーザーを登録する。My Drive 用には別のクライアントと専用アカウントを用意する。「外部」「テスト中」で Drive の権限を求める場合、更新トークンは7日で切れるため、再認可して入れ直す。
- このブランチを `main` に入れる前に、既存の本番公開ワークフローが Worker の変更を検知して動く点を確認する。βの手動公開と本番への反映は別々に判断する。

## チームを招待する

1. [台帳の例](../workers/karte-mcp/README.md#招待制βの設定確認)をもとにチームを追加する。本番の照合用の欄とチーム別の D1、Drive を確認する。テスターのメールアドレスの配列を `allowedEmails` に入れる。会社などのドメイン全体にブラウザ版を許す場合だけ `allowedDomains` を使う。MCP OAuth はメールアドレス単位で許可する。
2. GitHub Actions の **Karte MCP Beta Dry Run** を `main` から起動し、`team` を指定する。まず `deploy` をオフにして確認する。公開時は同じチームでオンにして起動し、環境の承認を通す。チームの文書用と監査用 D1 の更新後に Worker を公開する。
3. チームの Worker に `GOOGLE_OAUTH_CLIENT_ID`、`GOOGLE_OAUTH_CLIENT_SECRET`、チーム専用の `WEB_SESSION_SECRET` を設定する。共有ドライブには `GOOGLE_SERVICE_ACCOUNT_JSON` を使う。My Drive では下の設定ファイルを生成してから `node scripts/drive-oauth-setup.mjs --root "$FOLDER_ID" --config wrangler.beta.jsonc` を実行する。認証情報は端末や CI の共有ログに残さない。
4. `GET /healthz` と合成文書の検索で確認し、チームの `/mcp` と[テスター向け案内](KARTE_MCP_CLOSED_BETA_TESTERS.md)を送る。

## チーム独自のドメインを使う

1. 台帳のチームに `customHost`（例 `karte.example.org`）を入れ、台帳の先頭に SaaS 用のゾーン名 `saasZone`（例 `example.com`）を入れる。生成される Worker ルートは、そのゾーンの `karte.example.org/*`。
2. しずくは SaaS 用ゾーンで Cloudflare for SaaS を有効にする。プロキシを有効にした DNS レコード（例 `service.example.com` の AAAA に `100::`）を作り、フォールバック先に設定する。[Cloudflare のフォールバック設定](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/)
3. しずくは `customHost` をカスタムホスト名に追加する。お客さんにはそこからフォールバック先（例 `service.example.com`）への CNAME を設定してもらう。お客さん側も Cloudflare なら、CNAME は「DNS のみ」にする。Cloudflare でホスト名と証明書が両方とも `Active` になったことを確認する。[CNAME のプロキシ設定とルート](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/hostname-routing/#o2o-behavior)
4. チームの Google OAuth クライアントの戻り先に `https://<customHost>/auth/callback` を登録する。公開後にそのホストで `/healthz`、Google ログイン、`/mcp` を確認する。

Free・Pro・Business では100件まで含まれ、追加は1件0.10米ドル。有効化には支払い情報が必要。[Cloudflare の料金](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/) · [有効化の手順](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/enable/)

## テスターとトークンを管理する

`workers/karte-mcp` で作業する。台帳とアカウント ID を端末の環境変数に安全に読み込み、操作するたびにチームの設定を作り直す。生成したファイルの Worker 名、ホスト、DB と AUDIT の ID を手元で照合する。

```sh
node scripts/beta-config.mjs alpha
node scripts/put-members.mjs KTO-0001 KT-0002 --config wrangler.beta.jsonc --apply
node scripts/put-oauth-member.mjs tester@example.com KTO-0001 --config wrangler.beta.jsonc --apply
node scripts/put-actor-policy.mjs agent:muse:synthetic grant.json --config wrangler.beta.jsonc --apply
node scripts/issue-token.mjs agent:muse:synthetic --member KT-0002 --config wrangler.beta.jsonc --apply
node scripts/revoke-token.mjs agent:muse:synthetic --config wrangler.beta.jsonc --apply
```

- テスターを足すには許可リストを更新して同じチームを再公開する。読み取りだけなら名簿の設定は不要。書き込みを許すときは、名簿に残す ID をすべて指定する。ChatGPT の ID はメールに結び、テスターに再接続してもらう。
- 固定トークンにはテスターごとの agent 名を使い、必要な権限だけを付ける。表示されるトークンは安全な方法で本人に渡す。トークンを再発行すると以前のものは止まる。ポリシー全体を入れ替える場合は `put-policy.mjs` にも同じ `--config wrangler.beta.jsonc --apply` を付ける。
- Gemini の登録と権限設定は [Mac 版の手順](../workers/karte-mcp/README.md#mac-版-gemini-からつなぐ)に従い、両方のスクリプトに `--config wrangler.beta.jsonc` を付ける。
- テスターを外すには、許可メールを外し、該当する許可ドメインがあればそれも外して再公開する。テストユーザー登録も外す。固定トークンは取り消し、書き込みの割り当ては `put-oauth-member.mjs` の `--remove` で外す。チームの `DB` で対象メールの `oauth_grants` を削除する。共有ドメインの許可を外せない場合は、先に残す人をメールで列挙する。
- チームを止めるには Cloudflare で専用ホストを外し、専用 Worker の cron と Worker を停止する。Drive の権限と OAuth の許可を取り消し、台帳からチームを外す。公開が進行中なら止めてから作業する。D1 と Drive の削除は残す必要があるデータを確認してから行う。

## 同期と監査を確認する

チームのホストの `/healthz` は最後の同期処理が終わった時刻 `lastSyncAt`、成否 `ok`、失敗の種類 `reason` を返す。成功は HTTP 200、失敗や記録なしは 503。古い時刻が続くときは cron を確認する。

`reason` が `relogin` で My Drive の許可が切れた場合は、チームの設定を使って `node scripts/drive-oauth-setup.mjs --root "$FOLDER_ID" --config wrangler.beta.jsonc` を再実行する。ブラウザで許可し直し、次の同期後に `/healthz` が HTTP 200 になることを確認する。

GitHub のリポジトリ設定で Actions の変数 `KARTE_BETA_HEALTH_URLS` に、`https://beta.example.com` のようなチームの URL を 1 行に 1 件ずつ入れる。監視は毎時と手動で動き、各 URL の `/healthz` が HTTP 200 以外か `relogin` なら失敗する。変数が空なら確認せずに終わる。

Cloudflare の D1 画面で、対象チームの監査用 D1 を開く。検索と閲覧は `audit_events`、書き込みは `write_audit_events` の新しい行を見る。

```sql
SELECT recorded_at, actor_id, actor_id_sha256, operation, status
FROM audit_events ORDER BY recorded_at DESC LIMIT 20;

SELECT recorded_at, actor_id, actor_id_sha256, member_id, operation, status
FROM write_audit_events ORDER BY recorded_at DESC LIMIT 20;
```

`actor_id` に値がない固定トークンは、発行時の agent 名の SHA-256 で照合する。結果はチームの運用者だけで扱う。

## データ削除の依頼を受けたとき

チームの Drive で対象ファイルを削除し、必要に応じてゴミ箱からも消す。同期後に検索結果から消えたことを確認する。MCP が保存した版は同期で消えないため、チームの文書用 D1 の `doc_history` から対象の `doc_id` の行も削除する。監査記録の扱いはしずくが決める。
