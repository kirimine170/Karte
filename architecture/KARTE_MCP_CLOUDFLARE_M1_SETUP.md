# Cloudflare 版 Karte MCP（M1）を試す手順

M1 は読むだけの試作です．共有ドライブ `Karte` の中の `M1-test` フォルダにある合成データを，Cloudflare Workers の MCP から検索して読みます．本物の文書はまだ使いません．

設計の全体は [KARTE_MCP_CLOUDFLARE_DESIGN.md](KARTE_MCP_CLOUDFLARE_DESIGN.md) にあります．開発者向けの説明は [workers/karte-mcp/README.md](../workers/karte-mcp/README.md) です．

## 守ること

- サービスアカウントの鍵（JSON）と bot のトークンは，チャット，サンドボックス，リポジトリ，画面共有に出さないでください．
- 鍵のファイルは，リポジトリの外の安全な場所に置きます．Worker に入れたら，手元のファイルは消すか，パスワードつきの場所に移します．
- 作業はしずくのマシンで行います．

## 0. 準備

- Node.js の LTS．
- このブランチのリポジトリ．以下のコマンドは `workers/karte-mcp` で実行します．

```sh
cd workers/karte-mcp
npm ci
```

## 1. Google Cloud でサービスアカウントを作る

1. Google Cloud コンソールで，Karte 用のプロジェクトを開きます（#379 で使っているものでかまいません）．
2. **API とサービス → ライブラリ** で **Google Drive API** を有効にします．
3. **IAM と管理 → サービスアカウント → サービスアカウントを作成** を押します．名前は例えば `karte-mcp-m1` にします．プロジェクトのロールは付けなくてかまいません．
4. 作ったサービスアカウントの **鍵 → 鍵を追加 → 新しい鍵を作成 → JSON** を選びます．JSON がダウンロードされます．リポジトリの外に置いてください．
   - 組織のポリシーで鍵の作成が止められていると，ここでエラーになります（`iam.disableServiceAccountKeyCreation`）．そのときは，このプロジェクトだけ例外にするかを管理コンソールで決めます．分からなければ，止まった画面の文を伏せ字にして教えてください．
5. サービスアカウントのメールアドレス（`...@...iam.gserviceaccount.com`）を控えます．これは秘密ではありません．

## 2. 共有ドライブ `Karte` に試験用のフォルダを作る

1. 共有ドライブ `Karte` に `M1-test` フォルダを作ります．
2. リポジトリの `workers/karte-mcp/test/fixtures/workspace/content/` の中身を，フォルダの形のまま `M1-test` にアップロードします．例えば `content/projects/agents/note/alpha.md` は `M1-test/projects/agents/note/alpha.md` になります．中身はすべて合成データです．
3. 共有ドライブ `Karte` の **メンバーを管理** で，1. のサービスアカウントのメールアドレスを **閲覧者** で追加します．
   - サービスアカウントは組織の外のアドレスとして扱われます．追加できないときは，Workspace の管理コンソールか共有ドライブの設定で，外部との共有が止められていないかを確かめます．
4. 共有ドライブの ID と `M1-test` の ID を控えます．どちらもブラウザで開いたときの URL の `https://drive.google.com/drive/folders/<ID>` の部分です．

**まだ決めていないこと**：メンバーに入れると，サービスアカウントは共有ドライブ全体を見られます．M1 のあいだは，共有ドライブ `Karte` に本物の文書を入れず，`M1-test` だけにしておくのがおすすめです．本物の文書をこの共有ドライブに入れるか，試験用の共有ドライブを別に作るかは，M3 の前に決めます．

## 3. Cloudflare に D1 を作る

1. `hacksick.com` があるアカウントでログインします．

   ```sh
   npx wrangler login
   ```

2. D1 を2つ作ります．

   ```sh
   npx wrangler d1 create karte-docs
   npx wrangler d1 create karte-audit
   ```

3. 表示された `database_id` を，`wrangler.jsonc` の `REPLACE_WITH_DOCS_ID` と `REPLACE_WITH_AUDIT_ID` に入れます．
4. 同じファイルの `REPLACE_WITH_DRIVE_ID` に共有ドライブの ID を，`REPLACE_WITH_M1_TEST_FOLDER_ID` に `M1-test` の ID を入れます．
5. 表を作ります．

   ```sh
   npx wrangler d1 migrations apply DB --remote
   npx wrangler d1 migrations apply AUDIT --remote
   ```

この4つの ID は秘密ではありませんが，このブランチには入れずに手元だけで書き換えてください．

## 4. 鍵を Worker の secret に入れる

鍵のファイルを標準入力から渡します．画面にもコマンドの履歴にも中身は出ません．

```sh
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON < /安全な場所/karte-mcp-m1.json
```

入れ終わったら，手元の JSON は消すか，パスワードつきの場所に移します．

## 5. policy を入れる

最初はすべての agent が拒否されます．試験用の合成 policy（`agent:grok` に `agents` プロジェクトの search と read，機密度は internal まで）を入れます．

```sh
node scripts/put-policy.mjs test/fixtures/workspace/.mdsys/context/v1/policy.json --apply
```

## 6. 公開する

```sh
npx wrangler deploy
```

`https://karte-mcp.<アカウントのサブドメイン>.workers.dev` が表示されます．MCP の URL は，この後ろに `/mcp` を付けたものです．`karte.hacksick.com` にするのは M2 からです．

1〜2分待つと，cron が `M1-test` を取り込みます．取り込みの様子は次で見られます．

```sh
npx wrangler d1 execute DB --remote --command "SELECT scanning, generation, last_scan_at, failures, last_error FROM sync_state;"
npx wrangler d1 execute DB --remote --command "SELECT path FROM docs ORDER BY path;"
```

`docs` に `M1-test` の文書が並び，`failures` が 0 なら取り込みは終わっています．

## 7. 開発室の bot 用のトークンを出す

```sh
node scripts/issue-token.mjs agent:grok:dev --apply
```

D1 にはハッシュだけが入り，トークンは画面に1回だけ出ます．同じ名前で出し直すと，前のトークンは使えなくなります．

## 8. 開発室に URL とトークンを渡す

- 開発室が Grok Bot アプリに出す入力欄に，MCP の URL と `agent:grok:dev.<トークン>` を入れてください．Grok Bot のコネクタ設定に直接入れてもかまいません．Authorization の欄なら，先頭に `Bearer ` を付けます．
- チャットには貼らないでください．
- 入れ終わったら端末の画面を閉じます．コピーして貼ったときは，クリップボードの履歴も消します．

開発室は，`karte_search` で合成データを探し，手元の Go 版と同じ答えになるかを確かめます．

## 止めるとき

- bot を1つ止める：`node scripts/revoke-token.mjs agent:grok:dev --apply`．
- Drive への入り口を止める：共有ドライブのメンバーからサービスアカウントを外し，Google Cloud でその鍵を削除します．
- Worker を止める：`npx wrangler delete`．D1 も要らなければ `npx wrangler d1 delete karte-docs` と `npx wrangler d1 delete karte-audit`．
