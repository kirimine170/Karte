# macOS での使い方

配布された `Karte.app` は「アプリケーション」フォルダーに移してから開いてください。一時的な場所から開いた場合も Karte は起動します。画面上の案内は「閉じる」で消せます。

通常、データは `~/Library/Application Support/Karte/karte_data` に保存されます。Finder の「移動」から「フォルダへ移動」を選び、このパスを入力すると開けます。

古い版で `Karte.app` の隣に `karte_data` があった場合は、古いデータの隣に新しい版を置いて開くと引き継げます。既定の保存先を使っていて、そこに `karte_data` がまだなければ、古いデータをコピーします。元のデータはそのまま残ります。

すでに新しい保存先に `karte_data` がある場合や、アプリを一時的な場所から開いた場合は自動コピーを行いません。古いデータが見つからないときは、以前 `Karte.app` を置いていた場所を確認してください。別の保存先を指定していた場合は、そのフォルダーにデータがあります。

コピーに失敗しても Karte は新しい保存先で起動します。そのときは元のデータは古いフォルダーに残っています。

## Google 同期とキーチェーンの確認

Karte は Google のログイン情報を、macOS のログインキーチェーンに保存します。試し版は、配布用の証明書を設定していないとき、その場限りの署名（`codesign --sign -`）で作られます。新しいビルドでは署名が変わるため、前の版で許可したあとも確認が出ることがあります。[Apple の署名の解説](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)

- **Allow** は今回のアクセスを許可します。Karte は読み取った情報を、アプリを閉じるまで使います。
- **Always Allow** はこの版の Karte を許可する設定をキーチェーンに保存します。
- **Deny** を選んでも、保存したログイン情報や決定ログは消えません。同じ項目の読み取りをやり直すには、Google 同期の「もう一度試す」を押してください。

## 指紋や顔で確認するには

現在の `SecKeychainFindGenericPassword` は、ログインキーチェーンのパスワードを求める仕組みです。先に `LocalAuthentication` で本人確認をしても、キーチェーン側が Karte を信頼していなければパスワードの確認が出ます。

Touch ID などに切り替えるには、データ保護キーチェーンに移し、`SecAccessControl` の `userPresence` や `biometryAny` を使います。キーチェーンのアクセスグループを使うには通常、Apple Developer の App ID と、その権限を認めるプロファイルや署名が必要です。その場限りの署名では通常この権限を使えません。Face ID を使えるかは端末が対応しているかによります。[Apple のキーチェーンの解説](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)

いまのキーチェーンを使う場合も、同じ Team ID とアプリ ID（現在は `com.wails.Karte`）で Developer ID 署名を行い、項目のアクセス条件をその署名に合わせれば、同じ証明書で署名した更新時の確認を減らせる見込みです。App Store の外で配布するには、Apple Developer Program（年額約99米ドル）への加入と、Developer ID Application 証明書が必要です。CI では証明書と公証用の鍵を GitHub Secrets に登録し、必要な権限を付けて署名し、`notarytool` で公証してチケットを添付します。公証は Gatekeeper が確認するもので、キーチェーンのアクセス条件には署名を使います。[Apple の配布用署名の手順](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac) [Apple Developer Program](https://developer.apple.com/programs/)
