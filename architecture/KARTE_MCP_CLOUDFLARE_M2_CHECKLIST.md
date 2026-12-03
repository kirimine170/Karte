# Karte MCP（Cloudflare）M2：しずくの手作業チェックリスト

bot どうしで Karte の文書を読み書きできるようにするための，しずくの手元の作業です．上から順に進めてください．
コードの変更（書き込みの道具，根フォルダを変えたときの作り直し，カスタムドメインの準備）は PR に入っています．
main にマージすると自動で公開されます．公開しても，下の作業が終わるまでは今の読み取りがそのまま動き，書き込みは `denied` を返すだけです．

トークンは，チャット，ファイル，コマンドの欄に貼らないでください．

## 1. サービスアカウントの権限を上げる（Google）

- [ ] Google Drive で共有ドライブ `Karte` を開き，「メンバーを管理」を開く．
- [ ] M1 で作った Worker 用のサービスアカウント（`...@<プロジェクト>.iam.gserviceaccount.com`）の役割を「閲覧者」から「コンテンツ管理者」に変える．
- [ ] scope（Google が許す範囲）は，Worker のコードの中で `drive.readonly` から `drive` に変えてあります．Google Cloud の画面で変えるものはありません．ドメイン全体の委任も要りません．

## 2. 本物のフォルダを選んで，根フォルダを切り替える

- [ ] 共有ドライブ `Karte` の中で，Worker に見せるフォルダを決める．このフォルダが Karte の `content/` に当たります．手元の Karte が Drive に同期しているフォルダ（`content/` を写している所）を選ぶのがおすすめです．
- [ ] そのフォルダを開き，URL の `folders/` の後ろの文字列（フォルダ ID）を写す．
- [ ] GitHub の [Environments](https://github.com/kirimine170/Karte/settings/environments) で `karte-mcp-production` を開き，variable `KARTE_DRIVE_ROOT_FOLDER_ID` をその ID に変える．
- [ ] Actions の「Karte MCP Worker Deploy」で Run workflow（`main`）を押す．
- 根フォルダが変わると，cron が前の索引を消して，全体を作り直します．文書が多いと，終わるまで数十分かかることがあります．
- confidential と restricted の文書は，policy の上限を `internal` にしているので，bot には見えません．気になる文書は，そもそもこのフォルダに入れないのがいちばん安全です．
- 手元で `wrangler.jsonc` を使うとき（3章，4章）は，`DRIVE_ROOT_FOLDER_ID` も同じ値に書き換えておいてください（このファイルは commit しません）．

## 3. karte.hacksick.com を付ける（Cloudflare）

- [ ] DNS の変更の OK：このチェックリストを進めること自体を OK とみなします．Cloudflare が `karte.hacksick.com` のレコードと証明書を自動で作ります．ほかのレコード（Workspace のメールなど）は触りません．
- [ ] Cloudflare の DNS で，`karte.hacksick.com` のレコードがまだないことを確かめる．あると失敗します．
- [ ] Cloudflare の「My Profile → API Tokens」で，CI 用のトークン（`CLOUDFLARE_API_TOKEN` に入れたもの）を編集する．
  - 足す権限：Zone → `Workers Routes` → Edit．
  - 足す範囲：Zone Resources で `hacksick.com` だけ．
  - 公開が DNS の権限不足で失敗したときだけ，同じ範囲に Zone → `DNS` → Edit と Zone → `Zone` → Read も足す．
  - トークンの文字列は変わらないので，GitHub の secret は入れ直さなくてよいです．
- [ ] GitHub の `karte-mcp-production` に variable `KARTE_CUSTOM_DOMAIN` を足し，値を `karte.hacksick.com` にする．
- [ ] Run workflow（`main`）を押す．最後の確認で `https://karte.hacksick.com/mcp` が 401 を返せば成功です．
- [ ] 成功したら，variable `KARTE_MCP_URL` を `https://karte.hacksick.com/mcp` に変える．`workers.dev` の URL も残るので，今のコネクタは止まりません．

## 4. policy と名簿を入れる（手元の Mac）

Karte の作業フォルダで，`workers/karte-mcp` に入ります．`wrangler.jsonc` の D1 と Drive の ID は，手元だけで本物に書き換えておきます（M1 のときと同じ）．

```sh
cd workers/karte-mcp
npx wrangler login
npx wrangler whoami
node scripts/put-policy.mjs examples/policy.grok-bots.json --apply
node scripts/put-members.mjs KT-0001 KT-0002 KT-0003 KT-0004 KT-0005 KT-0006 --apply
```

- この policy は，`agent:grok:...` のすべての bot に，機密度 internal までの検索，読み取り，書き込みを許します．
- 名簿にあるメンバー ID の場所だけに書けます．保存先は `agents/<メンバーID>/` の下です．名簿を変えるときは，全員の ID を指定して入れ直します．

## 5. 共用のトークンを1本出す（手元の Mac）

```sh
node scripts/issue-token.mjs agent:grok:shared --apply
```

トークンは最後の行に1回だけ出ます．すぐ6章の手順で入れます．
前に bot ごとに出したトークンは，必要に応じて `node scripts/revoke-token.mjs <接続元ID> --apply` で止められます．
あとで bot ごとのトークンが必要になったら，`--member KT-0004` のように ID を付けて発行できます．

## 6. Grok Bot アプリにコネクタを1つ入れる

Grok Bot アプリの設定でコネクタ（MCP）を1つ足します．どの bot からも同じコネクタが見えます．

- [ ] URL：`https://karte.hacksick.com/mcp`（3章がまだなら `https://karte-mcp.shizuku-kirimine.workers.dev/mcp`）．
- [ ] 認証の欄：5章で出た文字列．欄の名前が Authorization なら，前に `Bearer ` を付けて入れる．
- [ ] トークンはチャットに貼らない．bot に「入れておいて」と頼まない．アプリの設定画面に直接入れる．
- [ ] 入れたら，その bot に「Karte で `agents` を検索して」と頼み，答えが返るか見る．

各 bot の説明（指示）に「Karte に書くときは `member_id` に自分の ID（例：`KT-0004`）を入れる」と書きます．ID は次の表に合わせます．

| bot | メンバー ID |
| --- | --- |
| 霧峰帝国 | `KT-0001` |
| 霧峰帝国立研究所 | `KT-0002` |
| HackSick | `KT-0003` |
| 霧峰帝国開発室 | `KT-0004` |
| 霧峰帝国工廠 | `KT-0005` |
| 霧峰帝国電子研究所 | `KT-0006` |

共用トークンでの名乗りは自己申告です．申告した ID と `self_declared = 1` が監査に残ります．見られる文書の機密度は `internal` までです．

## 7. 確かめ

- [ ] 開発室に「Karte に今日の日報を書いて，検索で見つかるか見て」と頼む．`agents/KT-0004/reports/<日付>.md` が Drive にでき，検索と読み取りで見つかれば成功です．
- [ ] ほかの bot から，その日報が読めるか見る．
- [ ] 監査は次で見られます．本文は入っていません．

```sh
npx wrangler d1 execute AUDIT --remote --command "SELECT recorded_at, actor_id, member_id, self_declared, status, path FROM write_audit_events ORDER BY recorded_at DESC LIMIT 20;"
```

## 8. サービスアカウントから，しずくのログインに切り替える

`Karte Drive Dev`（プロジェクト `karte-drive-dev`，対象は組織内）を使います．
クライアントの種類が「デスクトップアプリ」か確かめます．ブラウザから Mac に戻るために必要です．
対象が「外部」で公開ステータスが「テスト中」のアプリでは，Drive の更新トークンは7日で切れます．
配布用の `Karte Desktop`（`karte-desktop-release`）は，公開ステータスが「本番環境」になるまで使わないでください．[Google の説明](https://developers.google.com/identity/protocols/oauth2#expiration)

1. 手元の Mac で `cd workers/karte-mcp` を実行します．初回は `npm ci` で Wrangler を入れます．`npx wrangler login` で本番 Worker のある Cloudflare アカウントにログインします．
2. `node scripts/drive-oauth-setup.mjs --root <M1-test のフォルダ ID>` を実行します．クライアント ID と秘密を端末で入力し，ブラウザで許可します．
3. 表示されたメールが自分の `@hacksick.com` のアドレスで，フォルダを編集できると確かめたら，`y` を入力します．
4. GitHub の環境 `karte-mcp-production` に変数 `KARTE_DRIVE_AUTH=user_oauth` を足します．Actions で **Run workflow** を押します．対象のコードが main に入るときは，自動で実行されます．
5. 次のコマンドで同期を確かめます．`failures` が 0，`last_error` が空で，`last_scan_at` が更新されるか見ます．

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT failures, last_error, last_scan_at FROM sync_state;"
   ```

6. 元に戻すときは，GitHub の変数 `KARTE_DRIVE_AUTH` を消し，**Run workflow** を押します．サービスアカウントに戻ります．Drive 用に登録した secret は残してかまいません．

書き込んだファイルは，しずくの名前で作られます．すぐに戻せるよう，サービスアカウントの鍵はしばらく残し，運用が落ち着いたら消します．
しずくのログインが失効すると同期が止まり，`last_error` に理由が出ます．

- [ ] Karte Shared で `karte_search` と `karte_read` ができるか確かめます．
- [ ] `karte_write_note` で `member_id` に `KT-0004` を指定し，確認用の日報を書きます．
- [ ] 別の bot でその日報を検索して読みます．
- [ ] 手順5のコマンドで `sync_state` をもう一度見ます．
