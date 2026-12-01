# Karte MCP（Cloudflare）M2：しずくの手作業チェックリスト

bot どうしで Karte の文書を読み書きできるようにするための，しずくの手元の作業です．上から順に進めてください．
コードの変更（書き込みの道具，根フォルダを変えたときの作り直し，カスタムドメインの準備）は PR に入っています．
main にマージすると自動で公開されます．公開しても，下の作業が終わるまでは今の読み取りがそのまま動き，書き込みは `denied` を返すだけです．

トークンは，チャット，ファイル，コマンドの欄に貼らないでください．

## 1. サービスアカウントの権限を上げる（Google）

- [ ] Google Drive で共有ドライブ `Karte` を開き，「メンバーを管理」を開く．
- [ ] M1 で作った Worker 用のサービスアカウント（`...@<プロジェクト>.iam.gserviceaccount.com`）の役割を「閲覧者」から「コンテンツ管理者」に変える．
- [ ] scope（Google が許す範囲）は，Worker のコードの中で `drive.readonly` から `drive` に変えてあります．Google Cloud の画面で変えるものはありません．ドメイン全体の委任も要りません．
- 公開の直後は，前に取った読み取り用の許可証が最大1時間ほど残ります．その間は書き込みが `denied` になることがあります．1時間待ってから試してください．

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

## 4. policy を入れる（手元の Mac）

Karte の作業フォルダで，`workers/karte-mcp` に入ります．`wrangler.jsonc` の D1 と Drive の ID は，手元だけで本物に書き換えておきます（M1 のときと同じ）．

```sh
cd workers/karte-mcp
npx wrangler login
npx wrangler whoami
node scripts/put-policy.mjs examples/policy.grok-bots.json --apply
```

- この policy は，`agent:grok:...` のすべての bot に，機密度 internal までの検索，読み取り，書き込みを許します．
- 書き込みは，コードで「その bot 自身の `agents/<メンバーID>/` の下だけ」に絞ってあります．ほかの bot の場所や，ほかの文書には書けません．
- bot ごとに範囲を変えたいときは，`actors` に `"agent:grok:lab": {...}` のように足します．

## 5. bot ごとにトークンを出す（手元の Mac）

メンバー ID は今の名簿（`architecture/KARTE_BOT_SHARING_SETUP.md`）に合わせています．工廠と電子研究所は新しく足す案です．ID と名前を変えたいときは，コマンドの値を変えてください．

| bot | 接続元 ID | メンバー ID |
| --- | --- | --- |
| 霧峰帝国 | `agent:grok:teikoku` | `KT-0001` |
| 霧峰帝国立研究所 | `agent:grok:lab` | `KT-0002` |
| HackSick | `agent:grok:hacksick` | `KT-0003` |
| 霧峰帝国開発室 | `agent:grok:dev` | `KT-0004` |
| 霧峰帝国工廠 | `agent:grok:kosho` | `KT-0005` |
| 霧峰帝国電子研究所 | `agent:grok:denshi` | `KT-0006` |

1つずつ実行します．実行すると，最後の行に `agent:grok:teikoku.<長い文字列>` が1回だけ出ます．すぐ6章の手順でその bot のアプリに入れて，画面を消してから次へ進みます．

```sh
node scripts/issue-token.mjs agent:grok:teikoku --member KT-0001 --apply
node scripts/issue-token.mjs agent:grok:lab --member KT-0002 --apply
node scripts/issue-token.mjs agent:grok:hacksick --member KT-0003 --apply
node scripts/issue-token.mjs agent:grok:dev --member KT-0004 --apply
node scripts/issue-token.mjs agent:grok:kosho --member KT-0005 --apply
node scripts/issue-token.mjs agent:grok:denshi --member KT-0006 --apply
```

- `agent:grok:dev` は今のトークンにメンバー ID がないので，出し直します．出し直すと前のトークンは使えなくなるので，開発室のコネクタも新しいものに入れ替えてください．
- ほかの bot を足すときも同じ形です．接続元 ID は `agent:grok:<英小文字と数字>`，メンバー ID は次の番号（`KT-0007` など）にします．
- 名簿 `.mdsys/decision-members.json` にも，工廠と電子研究所を足しておくと，手元の Karte と揃います．
- 止めたいときは `node scripts/revoke-token.mjs agent:grok:kosho --apply` です．
- 終わったら，ターミナルの画面を消して閉じ，クリップボードも消してください．

## 6. 各 bot のアプリにコネクタを入れる（Grok Bot アプリ）

bot ごとに，その bot の Grok Bot アプリの設定でコネクタ（MCP）を足します．

- [ ] URL：`https://karte.hacksick.com/mcp`（3章がまだなら `https://karte-mcp.shizuku-kirimine.workers.dev/mcp`）．
- [ ] 認証の欄：5章で出た文字列．欄の名前が Authorization なら，前に `Bearer ` を付けて入れる．
- [ ] トークンはチャットに貼らない．bot に「入れておいて」と頼まない．アプリの設定画面に直接入れる．
- [ ] 入れたら，その bot に「Karte で `agents` を検索して」と頼み，答えが返るか見る．

## 7. 確かめ

- [ ] 開発室に「Karte に今日の日報を書いて，検索で見つかるか見て」と頼む．`agents/KT-0004/reports/<日付>.md` が Drive にでき，検索と読み取りで見つかれば成功です．
- [ ] ほかの bot から，その日報が読めるか見る．
- [ ] 監査は次で見られます．本文は入っていません．

```sh
npx wrangler d1 execute AUDIT --remote --command "SELECT recorded_at, actor_id, status, path FROM write_audit_events ORDER BY recorded_at DESC LIMIT 20;"
```
