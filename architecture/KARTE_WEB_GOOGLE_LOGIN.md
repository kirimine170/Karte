# ブラウザ版 Karte に Google でログインする

ブラウザ版では，許可した人が `public` と `internal` の文書を探して読めます．MCP と同じ Worker に置き，同じ D1 と検索を使います．公開は今の Actions で行います．

画面はデスクトップ版に合わせ，上にメニュー，左に文書の一覧，中央にプレビューを置いています．ブラウザ版は読むだけです．メニューで Light，Dark，High Contrast を選ぶと，同じブラウザに設定が残ります．

1. Google Cloud で Karte 用のプロジェクトを開き，OAuth 同意画面を作ります．Google Workspace 組織内の人だけが使う場合は，「内部」を選びます．
2. 「OAuth クライアント ID」を「ウェブ アプリケーション」で作ります．承認済みのリダイレクト URI に `https://karte.hacksick.com/auth/callback` を入れます．JavaScript 生成元の欄は空のままでかまいません．
3. しずくの Mac で次のコマンドを実行します．前の2つには Google Cloud で発行した値を入れます．`WEB_SESSION_SECRET` は `openssl rand -base64 32` で作ります．値はチャットに貼らないでください．

   ```sh
   cd workers/karte-mcp
   npx wrangler secret put GOOGLE_OAUTH_CLIENT_ID
   npx wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET
   npx wrangler secret put WEB_SESSION_SECRET
   ```

4. GitHub の Environment `karte-mcp-production` を開き，Environment secret `KARTE_WEB_ALLOWED_EMAILS` か Environment variable `KARTE_WEB_ALLOWED_DOMAINS` を設定します．複数入れる場合はカンマで区切ります．ドメインの例は `hacksick.com` です．ドメインで許可するときは，メールアドレスのドメインと，Google が確認した組織のドメインの両方が一致する必要があります．
5. 同じ Environment で `KARTE_CUSTOM_DOMAIN` が `karte.hacksick.com` になっていることを確かめ，Actions の `Karte MCP Worker Deploy` をもう一度動かします．CI はこの値を Worker の `WEB_HOST` に入れます．`wrangler deploy` は登録済みの secret を引き継ぎます．[Cloudflare の wrangler deploy の説明](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)
6. `https://karte.hacksick.com/` を開き，許可した Google アカウントで検索と閲覧ができることを確かめます．ログアウトしてから，許可していないアカウントで入れないことも確かめます．
7. 画面を止めるには，`npx wrangler secret delete GOOGLE_OAUTH_CLIENT_ID` などで画面用の secret を1つ消します．画面は 404 になり，MCP は今までどおり使えます．
