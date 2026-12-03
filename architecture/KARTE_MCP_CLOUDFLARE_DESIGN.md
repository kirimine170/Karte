# karte-mcp を Cloudflare に移す設計（Drive の `Karte` フォルダを正にする案）

- 作成：2026-11-30（霧峰帝国開発室）
- 改訂：2026-12-01．しずくの答えを入れて，無料枠で動かす形に作り直した．`karte.hacksick.com` の調べも足した．
- 状態：M1 に着手．2026-12-01 08:00 の答えで，残りの質問はひとまず提案どおりに決めた．
- 調べたもの：Karte の main（`bafa250`，#382 まで），#379 のブランチ `feature/google-drive-folder-sync`，`architecture/KARTE_BOT_SHARING_SETUP.md`，`architecture/GOOGLE_DRIVE_FOLDER_SYNC_TEST.md`，ノート `karte-bot-sharing-design-20261130.md`．Cloudflare と Google の公式資料（「16. 出典」）．`hacksick.com` の公開 DNS．
- この資料のために，push，PR，deploy はしていない．

## ブラウザ版

ブラウザ版は MCP と同じ Worker に置きます．D1 の索引と検索を共有でき，公開の CI も1つで済みます．画面は Google ログインと許可リストで保護し，`public` と `internal` の文書だけを表示します．MCP は従来のトークンで認証します．設定は [Google ログインの手順](KARTE_WEB_GOOGLE_LOGIN.md) を参照してください．

## 0. 決まったこと

### 2026-11-30

- MCP サーバーは Cloudflare Workers で動かす．しずくのマシンが寝ていても，bot が使えるようにする．
- 文書の本物は Google Drive の `Karte` フォルダに置く．
- しずくの手元の Karte（mac と Windows，Ubuntu は後で）は，今までどおり Drive と同期する．
- bot は Drive を直接さわらず，MCP を通して Karte の形式と検索を使う．

### 2026-12-01（しずくの答え）

| # | 質問 | 答え | この資料での扱い |
| --- | --- | --- | --- |
| 1 | Drive のアカウント | Google Workspace（共有ドライブ）を基本にする．個人の Drive の人もいるかもしれないので，それは後で対応する | 共有ドライブ＋サービスアカウントを基本にする．個人の Drive 用の入り方は後の作業にして，差し替えられる作りにしておく（「5.」） |
| 2 | Cloudflare の料金 | できるだけ無料枠で | 無料枠で動く形に作り直した．有料にする目安も決めた（「9.」） |
| 3 | bot が書ける場所 | 基本は `agents/` の下．「この文書に追記して」「この文書を書いて」のようにはっきり頼まれたときは，ほかの場所にも書いてよい | 頼まれたことを「作業の許可」として記録する作りにした（「7.」） |
| 3 | 同期 | 編集は両方向に伝える．削除も伝えてよい．bot に片づけや削除を頼んだときは，すぐ消さずにごみ箱のフォルダへ移す | `.trash/` に移す形にした．本当に消すのはしずくだけ（「7.」） |
| 4 | 決定ログ | hacksick.com で共有してよい．Google Drive でも同期する | Workers でも決定ログの道具を出す．記録は Drive に置く（「8.」） |
| 5 | 監査ログ | ひとまずずっと残す．困ったら期間を決めて，古いものから消す | D1 の別のデータベースに入れ，Drive にも毎日書き出す（「8.」） |
| 6 | URL | `karte.hacksick.com` のようなサブドメインにしたい | `hacksick.com` はもう Cloudflare の DNS を使っているので，無料のまま Custom Domain にできる（「10.」） |

### 2026-12-01 08:00 JST（しずくの答え，その2）

- 共有ドライブ `Karte` を作った．Workspace の共有ドライブが使える．
- Worker は，`hacksick.com` のゾーンがある Cloudflare のアカウントに置いてよい．
- ほかの質問は，ひとまず提案どおりで進める．
  - 頼まれたときの書き込みは，段階1（自己申告＋記録＋元に戻せる）から始める．
  - 決定ログは，共有ドライブの `.karte/decision-log/` に寄せる．
  - 共有ドライブに書き出す監査ログは，共有ドライブのメンバーに見えてよい．
  - Google の Drive MCP に寄せる前提で進める．Drive を呼ぶ部分は差し替えられる形にする．
- M1 では，共有ドライブ `Karte` の中に `M1-test` フォルダを作り，合成データだけを入れて試す．本物の文書をこの共有ドライブに入れるか，テスト用の共有ドライブを別にするかは，M3 の前に決める．

## 1. 結論（おすすめ）

1. Workers 版は TypeScript で書き直す．今の Go の karte-mcp は「仕様と正解データ」として残し，同じテストデータで同じ答えが出るかを比べる．
2. Google へは，**サービスアカウント**で入る．共有ドライブ `Karte` のメンバーにして，そこだけを見せる．個人の Drive 用の入り方（しずくの OAuth）は後で足す．
3. **無料枠で動かす**．重い処理は小さく分けて，1分ごとの cron で少しずつ進める．大きい作り直しは，しずくの手元の Karte が起きているときに手伝う形も用意する（「9.」）．
4. 検索は D1 に索引を持つ．FTS5 の trigram で候補を絞り，順位づけは今の Go の点数の付け方をそのまま移す．
5. 書き込みは，基本は `agents/` の下．はっきり頼まれたときだけ，ほかの文書にも書ける．そのときは，誰がいつ何を頼んだかを一緒に記録し，前の版を `.trash/` に残す．
6. 削除は伝えるけど，すぐには消さない．`Karte/.trash/` に移す．本当に消すのはしずくだけ．
7. 決定ログも Workers から使えるようにして，記録は Drive の `Karte/.karte/decision-log/` に置く．
8. 監査ログはずっと残す．D1 は無料だと1つ 500 MB までなので，監査用のデータベースを分ける．Drive にも1日1ファイルで書き出す．
9. URL は `https://karte.hacksick.com/mcp`．Workers の Custom Domain で，追加の料金はかからない見込み．
10. **Google の新しい決まり**（Workspace AI Tools Addendum，2027-02-01 から）：共有ドライブとサービスアカウントの形でも，この Worker はたぶん対象になる．Drive を呼ぶ部分を差し替えられるようにしておき，索引は30日以内に作り直す．しずくが Workspace の管理者なら，管理画面でこの道具を見たり止めたりできる（「11.」）．

### 最初の小さな目標（M1，無料枠）

テスト用のデータだけを入れた共有ドライブ（またはそのフォルダ）を，読むだけの Workers 版 MCP（`karte_search` と `karte_read`）で，開発室の bot 1つから検索できること．URL は最初は `workers.dev` でもよい．本番のデータも書き込みもまだ使わない．無料枠の CPU 10 ms におさまるかも，ここで測る．

## 2. 今の作り（調べた結果）

### karte-mcp

- 入口は `cmd/karte-mcp/main.go`．中身は `internal/contextcore` と `internal/contextcore/mcp`，`internal/decisionlog`．全部 Go（`go 1.25`）．
- `--agent-http 127.0.0.1:8791 --shared-context` のとき：
  - `POST /mcp` だけを受ける．`Origin` ヘッダーがあると断る．JSON を1つ受けて1つ返す，簡単な Streamable HTTP．プロトコルは `2025-06-18` と `2025-03-26`．
  - 毎回のリクエストで `Authorization: Bearer` を確かめる（`decisionlog.AuthenticateAgent`）．
  - 待ち受けはループバックだけ．外へは Cloudflare の名前つきトンネルで出している．
- トークン：
  - 形は `<agent>.<base64url で 32 バイト>`．agent は `agent:grok:<name>` の形．
  - 保存先は `.mdsys/decision-agents.json`．中身は agent 名と SHA-256 の hex だけ．取り消しはその行を消すだけ．
- 権限：
  - `.mdsys/context/v1/policy.json` を毎回読み直す．agent ごとに `search`，`read`，`propose`，`write` などの能力，プロジェクト，機密度の上限を決める．
  - メンバー名簿は `.mdsys/decision-members.json`（しずくが KT-0000，bot が KT-0001 から）．
- 道具：
  - `karte_search`：`content/` の下の `.md` を**毎回全部読んで**，文字列が含まれるかで点数をつける（`lexicalScore`：題名 8，タグ 5，本文 3，語ごとに 3/2/1/1）．索引は持っていない．1件 2 MiB まで．
  - `karte_read`：`doc_id` で1件読む．
  - `karte_write_report`：`content/agents/<メンバーID>/reports/YYYY-MM-DD.md` に書く．機密度は `public` か `internal` だけ．上書きは，前の SHA-256（`base`）が合うときだけ（CAS）．frontmatter を作って，読み直して形を確かめてから書く．
  - `karte_propose_decision`，`karte_record_decision`，`karte_update_decision`，`karte_decision_history`：決定ログ．`.mdsys/decision-log*` と `.mdsys/ephy/outbox` を使う．
- 監査：`contextcore.RecordAudit` で，誰がいつ何をしたかを `.mdsys` に残す．

### Drive のフォルダ同期（#379，まだ main に入っていない）

- 権限は2つ．`drive.file`（保存用）と `drive.readonly`（選んだ `Karte` フォルダの検索と取り込み用）．どちらも PKCE つきのループバック OAuth．
- 約30秒ごとに，フォルダの木を `files.list` でたどる．changes API は使っていない．
- **追加だけ**．編集，削除，名前の変更は伝わらない．Markdown は `content/`，画像は `data/image/`，CSV は `data/csv/` に入る．
- 同じ名前で中身が違うときは，別の名前で取り込む．記録は `.mdsys/google-drive-sync.json`．
- タグとリンクは Drive の説明欄に `Karte tags:` と `Karte link:` の行で書く．説明欄は，そのファイルを見られる人全員に見える．
- `.mdsys/` は同期されない．つまり policy，名簿，トークンは Drive に出ていない．

## 3. 使い回せるもの，書き直すもの

| もの | 今 | Workers では |
| --- | --- | --- |
| JSON-RPC の受け答え（`dispatch`，`initialize`，`tools/list`） | Go | 書き直す．形はそのまま．Cloudflare の Agents SDK の `createMcpHandler` も使えるけど，今の受け答えに合わせるなら自前の小さな実装でもよい |
| 道具の名前と入力の形（JSON Schema） | Go の map | **そのまま移す**．bot 側の設定を変えずに済む |
| トークンの形と確かめ方 | `.mdsys/decision-agents.json` | 形と SHA-256 の比べ方はそのまま．置き場所を D1 に変える |
| policy と名簿の考え方 | `.mdsys` の JSON | 中身の形はそのまま．置き場所を D1 に変える |
| 検索の点数の付け方 | `lexicalScore` | **そのまま移す**．候補の絞り込みだけ FTS5 にする |
| frontmatter の形，日報の形 | Go（yaml.v3） | 移す．同じ文字列になるかを正解データで確かめる |
| ファイルを直接読む，フォルダをたどる | `os`，`filepath.WalkDir`，シンボリックリンクの確認 | **使えない**．Drive API と D1 に置き換える |
| 書き込みのロックと CAS | `canonical.WithWriter`，`.mdsys/write.lock`，`WriteCAS` | **使えない**．Durable Object を1つ置いて，そこを通して書く．Drive 側の条件つき更新は「7.」 |
| 決定ログ | `.mdsys/decision-log*`，ephy の outbox | 移す．記録の置き場所を Drive の `Karte/.karte/decision-log/` に変える（「8.」）．トークンの表は移さない |
| 監査ログ | `.mdsys` のファイル | 監査用の D1 にする．項目は `AuditEvent` に「作業の許可」を足す．Drive にも毎日書き出す |

### 言語について

- Workers が正式に対応しているのは JavaScript，TypeScript，Python，Rust．Go は WebAssembly にすれば動く．
- Go をそのまま WebAssembly にしても，ファイル，`net/http` の待ち受け，ロックはどれも使えない．中身の多くは書き直しになる．Worker の起動は 1 秒以内という上限もあり，大きい Go の wasm は不利．
- Karte には TypeScript のフロントエンドがあるので，型やテストの道具はそろっている．
- だから TypeScript で書き直すのがよいと思う．置き場所はリポジトリの `workers/karte-mcp/` を考えている．
- 二重に持つことになるので，ずれないように，同じテストデータ（`scripts/unix/testdata/synthetic-workspace/` など）に対する Go 版の答えを正解データとして保存し，Workers 版のテストで比べる．

## 4. 全体の形（無料枠向け）

```
 bot たち ──HTTPS + Bearer──▶ https://karte.hacksick.com/mcp（Worker「karte-mcp」）
                                │  ├ D1「karte-docs」：索引，本文，policy，名簿，トークンのハッシュ，作業の許可
                                │  ├ D1「karte-audit」：監査ログ（ずっと残す）
                                │  ├ Durable Object「writer」（SQLite 版）：書き込みを1本にする，Google のアクセストークンを持つ，同期の続きの位置を持つ
                                │  └ Secrets：サービスアカウントの鍵
                                │
                cron（1分ごと）  ├──▶ 同期を少しだけ進める（changes API を1ページ，ファイルを数件）
                cron（1日1回）   └──▶ 監査ログを Drive に書き出す，突き合わせを始める，週1回は作り直しを始める
                                │
                                ▼
              Google 共有ドライブ `Karte`（本物）
                ├ content/ ほか（文書）
                ├ .karte/decision-log/（決定ログ）
                ├ .karte/audit/（監査ログの書き出し）
                └ .trash/（片づけたもの）
                                ▲
                                │  #379 の同期（両方向に直す）
              しずくの手元の Karte（mac，Windows）．起きているときは，大きい作り直しも手伝える
```

- 読むとき：D1 で探して，本文も D1 から返す．Drive には毎回聞きに行かない．
- 書くとき：writer を通して Drive に書き，できたら D1 にも入れる．
- Drive の変更：1分ごとの cron が少しずつ D1 に取り込む．
- しずくのマシンは，ふだんの流れには入らない．

## 5. Google の鍵と権限

### 基本：サービスアカウント＋共有ドライブ（2026-12-01 に決定）

- 共有ドライブ `Karte` を作り，サービスアカウントを「コンテンツ管理者」でメンバーにする．見える範囲はその共有ドライブだけになる．
- サービスアカウントは自分の保存容量を持たない．でも共有ドライブのファイルは組織の容量に入るので，新しいファイルも作れる．
- 共有ドライブは Workspace の一部のプラン（Business Standard 以上など）で使える．`hacksick.com` の Workspace のプランで使えるかを確かめてほしい（「15.」）．
- 鍵（JSON）は，しずくが自分のマシンで `wrangler secret put` で入れる．チャット，サンドボックス，リポジトリには出さない．
- Worker は鍵から JWT を作ってアクセストークンをもらい，約1時間 writer に持っておく．署名は1時間に1回ほどなので，無料枠の CPU にも響きにくい．
- Drive API には `supportsAllDrives=true` を付ける．#379 にも同じ対応が要る．
- Workspace の管理者は，管理画面でサービスアカウントの権限を見たり止めたりできる．

### 後でやること：個人の Drive

- 個人の Gmail では共有ドライブを作れない．サービスアカウントはマイドライブに新しいファイルを作れない．
- そのため個人の Drive の人には，その人の OAuth（`drive.file`）で入る形を後で足す．`drive.file` は，そのアプリが作ったファイルと選んだファイルしか見えない．なので，その人の `Karte` フォルダの中身は，Karte のアプリから作ったものに限る，という使い方になる．
- 同意画面が「外部」で「テスト中」だと，更新トークンは7日で切れる．公開するなら Google の確認が要る．
- Drive を呼ぶ部分は `DriveAccess` にまとめ，`connectDrive` でサービスアカウント版と OAuth 版を差し替えられる．本番は `DRIVE_AUTH` を置かず，サービスアカウントのままにする．しずくの OAuth に切り替えるときは，`DRIVE_AUTH=user_oauth` と `GOOGLE_DRIVE_REFRESH_TOKEN` を Worker に置く（Google の同意と更新トークンが先に要る）．Google の Drive MCP 版の差し込みは後でよい（「11.」）．

## 6. 検索の索引

### 表（D1「karte-docs」）

- `docs`：`drive_file_id`，`path`，`doc_id`，`title`，`project`，`kind`，`sensitivity`，`tags`，`updated_at`，`sha256`，`md5`，`body`，`indexed_at`．
- `docs_fts`：FTS5 の仮想表．`tokenize='trigram'` で，`title`，`tags`，`body` を入れる．
- `sync_state`：changes API の `pageToken`，作り直しの続きの位置，失敗の回数．

### 探し方（CPU を Worker で使わない形）

1. 3文字以上の語は，FTS5 の trigram で候補を取る．日本語でも部分一致で使える．
2. 1〜2文字の語は trigram では当たらないので，`instr` で探す．
3. 点数づけ（今の `lexicalScore`）も，SQL の `instr` と `CASE` で D1 の中で計算する．Worker は上位の結果を JSON にするだけにする．無料枠の CPU 10 ms を守るため．
4. policy の範囲外のものは，SQL の条件で先に外す．
5. 意味で探す検索（Vectorize）は後回し．無料枠にも枠はあるけど，埋め込みを作る手間と，30日の決まり（「11.」）がある．

### 新しくする方法（小さく分ける）

| 方法 | 1回でやること | 無料枠での目安 |
| --- | --- | --- |
| MCP で書いたとき | その文書だけ D1 を更新 | 1回で終わる |
| 1分ごとの cron | `changes.list` を1ページ（例えば20件）．中身が変わったファイルを，合計 512 KB くらいまでダウンロードして D1 へ．残りは次の分へ | 外への通信は1回で数件．上限 50 に遠い |
| 毎日の突き合わせ | フォルダの一覧を少しずつ取り，`md5Checksum` が違うものに印をつける．中身の取り込みは1分ごとの cron に任せる | 何回かの cron に分ける |
| 週1回の作り直し | 全部の文書に「作り直し」の印をつけ，1分ごとの cron が少しずつ読み直す．終わったら古い行を消す | 2,000 件で，1分 10 件なら 200 分ほど |
| 手元の Karte が手伝う（任意） | しずくの Karte が起きているとき，手元のファイルから索引の行を作って Worker に送る | Drive API を使わずに済む |

- frontmatter は先頭だけ読む．本文の SHA-256 は WebCrypto で計算する．どちらも CPU は少ない．
- 1つで 10 ms を超えるような大きい文書は，`too_large_for_free` として記録し，検索には題名とタグだけ入れる．これが増えたら有料にする目安にする．
- D1 の1行は 2,000,000 バイトまで．今の Markdown の上限 2 MiB より少し小さいので，本文の上限を 1.9 MB にそろえる．
- 書いた行の数（無料は1日 10 万）は，FTS5 の中の表の書き込みも数えられるかもしれない．M0 で `meta.rows_written` を見て確かめる．

## 7. 書き込み，作業の許可，削除，衝突

### 書ける場所

| 場所（共有ドライブ `Karte/` の下） | ふだん | はっきり頼まれたとき |
| --- | --- | --- |
| `agents/<メンバーID>/` | bot が書ける | 同じ |
| `agents-inbox/<ID>/` | bot が書ける | 同じ |
| それ以外の文書 | 書けない | 「作業の許可」があれば，追記，書き直し，新しく作る，`.trash/` へ移す，ができる |
| `confidential`，`restricted` の文書 | 書けない | 段階2の許可（下）があるときだけ |
| `.karte/`（決定ログ，監査） | 決まった道具だけ | 同じ |

### 作業の許可の表し方

道具 `karte_edit_doc` を足す．入力は次のとおり．

- `doc_id` か `path`
- `op`：`append`（追記），`replace`（書き直し），`create`（新しく作る），`trash`（`.trash/` へ移す）
- `content`，`base`（前の SHA-256．`append` と `replace` では必須）
- `instruction`：誰が，いつ，何と頼んだか
  - `by`：頼んだ人のメンバーID（例：`KT-0000`）
  - `at`：頼まれた時刻
  - `text`：頼まれた文をそのまま
  - `source`：チャットのスレッドなど，あれば

確かめ方は2段階にする．

- **段階1：自己申告の頼み（M3 から）**
  - bot が `instruction` を付けて書く．Worker は，その文が本当に言われたかまでは確かめられない．
  - そのかわり，次の条件で守る．
    - policy で，その bot に `write_on_request` の能力があるとき．
    - 書ける範囲は，policy で決めたプロジェクトだけ．機密度は `internal` まで．
    - 書く前の版を `.trash/versions/` に残す．`base` が合わなければ書かない．
    - 監査に `instruction` を全部残す．
    - 1日1回，「`agents/` の外に書いたもの」の一覧を `agents/_digest/YYYY-MM-DD.md` に書く．しずくがあとで見られるように．
- **段階2：確かめられる許可（後で）**
  - しずくが，Karte の画面などから「許可」を作る．D1 の `write_grants` に，`grant_id`，bot，対象（文書かフォルダ），できる操作，期限，許可した人が入る．
  - bot は `grant_id` を付けて書く．`confidential` と `restricted` は，この段階2のときだけにする．
  - 許可を作れるのは，人のトークン（`human:KT-0000` など）だけ．

### 削除と片づけ

- bot は Drive の `files.delete` も，Drive のごみ箱も使わない．`Karte/.trash/YYYY-MM-DD/<元の場所>` に移す．移した人，時刻，元の場所は `appProperties` と監査に残す．
- Drive のごみ箱は30日で完全に消えてしまう．だから Karte 自身の `.trash/` を使う．
- `.trash/` を本当に空にするのは，しずくだけ．
- 検索では `.trash/` の下は出さない．頼まれたときだけ探せるようにする．

### 衝突のルール

1. 書き込みは全部 writer を通す．同じパスへの書き込みが同時に走らない．
2. 書き直しは，`base` の SHA-256 が Drive の中身と合うときだけ．Drive API v3 には条件つきの更新がない．v2 の `If-Match` が使えるかは M2 で確かめる．使えなければ，writer の中で「読む→比べる→書く→読み直す」をする．
3. 手元と Drive の両方で変わっていたら，消さずに両方残す．後から来たほうを `<名前>.conflict-<端末>-<時刻>.md` にする．

### 手元の Karte（#379）の直し

- 今は追加だけ．次を足す．
  - 編集を両方向に伝える．Drive のファイル ID と手元のパスの対応，前回の md5 と SHA-256 を `.mdsys/google-drive-sync.json` に持つ．
  - 削除も伝える．どちら側で消しても，もう一方では `.trash/` に移す．すぐには消さない．
  - 名前の変更と移動は，Drive のファイル ID で追う．
  - 両方で変わっていたら，別名で両方残す．
  - 共有ドライブに対応する（`supportsAllDrives` など）．
- 同期の間隔は今の約30秒のままでよい．

## 8. 決定ログと監査ログ

### 決定ログ（2026-12-01：hacksick.com で共有，Drive でも同期）

- 置き場所：共有ドライブの `Karte/.karte/decision-log/`．今の `.mdsys/decision-log/` と `.mdsys/decision-log.json`，`.mdsys/decision-members.json` を，ここと同期する．
- **トークンの表（`.mdsys/decision-agents.json`）は同期しない**．Worker は D1 に自分の表を持つ．
- 記録は1件1ファイルにする．追記だけなので，ぶつかりにくい．
- Workers では，`karte_propose_decision`，`karte_record_decision`，`karte_update_decision`，`karte_decision_history` を出す．決定の受け入れは，今までどおり人がする．
- 今の決定ログの Drive 同期（`internal/googlesync`，`drive.appdata` を使う）は，サービスアカウントからは見えない．この共有ドライブの形に寄せるかを決めてほしい（「15.」）．

### 監査ログ（2026-12-01：ひとまずずっと残す）

- 置き場所は2つ．
  - D1「karte-audit」：検索しやすい最近の記録．文書の D1 とは分ける．
  - Drive の `Karte/.karte/audit/YYYY/MM/DD.jsonl`：1日1回，cron が前の日の分を書き出す．こちらがずっと残る本物．
- 項目は今の `AuditEvent` と同じ．`agents/` の外への書き込みでは，`instruction` か `grant_id` も入れる．
- 量の見積もり：1件 400 バイトほど，1日 1,000 件なら，1年で約 150 MB．D1 は無料だと1つ 500 MB までなので，3年ほどもつ．
- D1 が 400 MB をこえたら，Drive に書き出し済みの古いものから D1 を消す．Drive の分は残す．
- 困ったことが起きたら，しずくが期間を決めて，Drive の古いものから消す．
- 注意：Drive に置くと，共有ドライブを見られる人には見える．中身は，誰がいつどの文書に何をしたかで，本文は入れない．

## 9. 無料枠で動かす

### 無料枠の数字（2026-12-01 に公式資料で確認）

| 項目 | 無料 | この設計で使う量の目安 |
| --- | --- | --- |
| Workers のリクエスト | 1日 100,000（UTC の 0 時に戻る） | bot 6つで1日 600 回ほど，cron で 1,440 回ほど |
| 1回の CPU 時間 | 10 ms（ネットワークを待つ時間は入らない） | 検索の点数づけを D1 に任せて守る |
| 1回で外に出す通信 | 50（Cloudflare の中のサービスは 1,000） | cron 1回で数件にしぼる |
| cron の数 | アカウントで 5 | 2つ（1分ごと，1日1回） |
| cron 1回の時間 | 15 分まで．CPU は 10 ms | 小さく分ける |
| D1 | 1日に読む行 500 万，書く行 10 万．1つ 500 MB，合計 5 GB，10 個まで | 文書用と監査用の2つ |
| D1 の巻き戻し | 7日 | 何かあったときに戻せる |
| Durable Objects | SQLite 版が使える．1日 100,000 リクエスト，13,000 GB 秒，合計 5 GB | writer 1つ |
| KV | 読む 1日 10 万，書く 1日 1,000 | 使わなくてよい（writer で足りる） |
| Queues | 1日 10,000 操作．保存は 24 時間 | 使わなくてよい．使うなら同期の仕事の受け渡し |
| R2 | 月 10 GB，書く系 100 万回，読む系 1,000 万回 | 本文が D1 に入りきらなくなったら使う |
| Workers のログ | 1日 20 万件，3日残る | 足りる |
| WAF のレート制限 | 1ルール，IP ごと | `/mcp` に1つ |

### 無料で動くもの

- MCP の読み取り（検索，読む）：D1 に1〜2回聞くだけ．CPU も少ない．
- 日報や小さな文書の書き込み：Drive に1〜2回，D1 に数回．
- 1分ごとの差分の取り込み：1回で数件ずつ．
- 週1回の作り直し：何百回かの cron に分ければできる．
- 監査ログの書き出し：1日1回．

### 有料にしないと難しいもの

- 1回で何十件もの大きい文書を読み直すこと（CPU 10 ms，通信 50 回）．
- 本文が 400 MB をこえるほど文書が増えること（D1 は1つ 500 MB まで）．その前に本文だけ R2 に移せば，無料のまま少し延ばせる．
- 意味で探す検索を本格的に使うこと．

### 有料（月 5 ドル）にする目安

次のどれかが続いたら，しずくに相談して有料にする．

- CPU の上限で止まる（`exceededCpu`）のが，調整したあとも1日に何回も出る．
- 同期の遅れが，ふだんから15分をこえる．
- D1 の文書用が 400 MB をこえる，または1日に書く行が 8 万をこえる日がある．
- Workers のリクエストが1日 7 万をこえる．

### もう1つの案：同期は手元の Karte に任せる

- Worker は D1 から読むだけにし，bot の書き込みは D1 の「送り待ち」に置く．しずくの Karte が起きたときに，それを Drive に書き，手元の文書から D1 の索引を作り直す．
- よいところ：Cloudflare に Google の鍵を置かない．CPU も通信もほとんど使わない．
- 困るところ：しずくのマシンが寝ていると，bot の書き込みが Drive に届かない．索引も古くなる．最初の「マシンを動かさなくても」という目的から外れる．
- なので，ふだんは本線（Worker が小さく同期する）にして，大きい作り直しだけ手元が手伝う，の組み合わせをおすすめする．

## 10. `karte.hacksick.com` で動かす

### workers.dev とは

- Cloudflare の Workers には，最初から `<名前>.<アカウント名>.workers.dev` という URL が付く．すぐ試せる．
- Cloudflare は，本番では自分のドメインを使うようにすすめている．

### 調べた結果（2026-12-01 01:45 ごろ JST，公開 DNS）

- `hacksick.com` のネームサーバーは `magdalena.ns.cloudflare.com` と `rob.ns.cloudflare.com`．SOA も Cloudflare．
- つまり `hacksick.com` は，もう Cloudflare の DNS を全部使う形（フル設定）になっている．
- `hacksick.com` の A レコードは Cloudflare の IP（`104.21.59.188`，`172.67.182.114`）．Cloudflare の proxy を通っている．
- `karte.hacksick.com` は，まだレコードがない（NXDOMAIN）．名前は空いている．

### 無料でできるか

- Workers の Custom Domain は，Cloudflare のゾーンの中のドメインかサブドメインを，Worker につなぐしくみ．DNS レコードと証明書は Cloudflare が作ってくれる．公式資料に，有料プランだけという条件は書かれていない．
- 他の DNS を使ったまま Cloudflare につなぐ「CNAME 設定（部分設定）」は Business 以上の有料プランだけ．でも `hacksick.com` はフル設定なので，これは要らない．
- なので，**無料のまま `karte.hacksick.com` にできる見込み**．

### 手順

1. `hacksick.com` のゾーンと，Worker を置く Cloudflare のアカウントが同じかを確かめる．違うなら，ゾーンがあるアカウントに Worker を置く．
2. Worker の設定に次を書く．または管理画面の Worker の「Settings → Domains & Routes → Add → Custom Domain」で `karte.hacksick.com` を入れる．
   ```toml
   routes = [
     { pattern = "karte.hacksick.com", custom_domain = true }
   ]
   ```
3. deploy すると，Cloudflare が `karte.hacksick.com` の DNS レコードと証明書を作る．自分で DNS を足す必要はない．
4. WAF のレート制限を `karte.hacksick.com/mcp` に1つ作る（無料は1ルール）．
5. bot の MCP の URL を `https://karte.hacksick.com/mcp` にする．
6. 落ち着いたら `workers_dev = false` にして，`workers.dev` の URL を止める．
- deploy と DNS の変更は，しずくの承認を取ってからにする．
- 今の Cloudflare トンネルで使っている名前があれば，`karte` とぶつからないかを確かめる．

## 11. Google の新しい決まり（Workspace AI Tools Addendum）

2026-11-24 に公開され，2027-02-01 から効く．今回の答えをふまえて，短く書き直す．私は法律の専門家ではないので，読み方はしずくに確かめてほしい．

- 共有ドライブとサービスアカウントにしても，bot（AI）が動かす道具なので，この Worker はたぶん対象になる．
- 決まり1：AI エージェントが動かす道具は，Google の MCP（`drivemcp.googleapis.com` など）か Workspace CLI を使う．REST API を直接呼ぶと，Standard の上限に抑えられる．私たちの量なら上限は問題ないけど，「使うこと」とされている点は残る．
- 決まり2：埋め込みや索引のような派生データは30日まで．接続を切ったら，データも派生データも残さない．
- この設計での対策：
  - Drive を呼ぶ部分を「Drive アダプター」にまとめた（「5.」）．Google の Drive MCP で必要なこと（共有ドライブの指定，Markdown の作成と更新，変更の一覧）ができると分かったら，そちらに差し替える．M2 の前に確かめる．
  - 索引は週1回作り直すので，30日より古い索引は残らない．
  - 鍵を外したときに，D1 の本文と索引を消すスクリプトを用意する．
  - 監査ログは Google のデータから作ったものではなく，私たちの操作の記録．Drive に書き出す分は，しずくのデータとして扱う．
- よい点：しずくが `hacksick.com` の Workspace の管理者なら，管理画面でこの道具のアクセスを見たり止めたりできる．Google がこの決まりで目指していることにも合う．

## 12. 進め方

| 段階 | 中身 | 終わりの目安 | 本番のデータ | プラン |
| --- | --- | --- | --- | --- |
| M0 準備 | `workers/karte-mcp/` の骨組み．Go 版から正解データを作る．`wrangler dev` と vitest で動かす．CPU と D1 の書いた行を測る | テストデータで Go 版と同じ検索結果．1回の CPU が 10 ms におさまる | 使わない | 無料 |
| **M1 読むだけ** | テスト用の共有ドライブ（合成データだけ）．1分ごとの cron で索引を作る．`karte_search` と `karte_read`．開発室の bot 1つ | 開発室の bot から検索と読み取りができる．手元の karte-mcp と同じ答え | 使わない | 無料 |
| M2 書く | `karte_write_report`．writer．監査（D1 と Drive）．`karte.hacksick.com` につなぐ．Drive MCP が使えるかを確かめる | 1件書いて，Drive に入り，しずくの手元に届く | 使わない | 無料 |
| M3 本番 | 本番の共有ドライブ．全 bot のトークン．policy と名簿を D1 へ．`karte_edit_doc`（段階1）と `.trash/`．#379 の両方向の同期 | 各 bot が日報を1回書き，手元に届く．頼まれた追記が監査に残る | 使う | 無料 |
| M4 決定ログ | 決定ログを `.karte/decision-log/` で同期．Workers で決定ログの道具 | 提案から受け入れまでが，Drive を通って手元にも届く | 使う | 無料 |
| M5 仕上げ | 段階2の許可．週1回の作り直しと突き合わせ．トンネル版を止める | しずくのマシンが寝ていても困らない | 使う | 目安をこえたら有料 |
| 後で | 個人の Drive（OAuth 版のアダプター），意味で探す検索，Ubuntu | — | — | — |

- deploy，共有ドライブの共有，鍵を入れる作業，DNS の変更は，どれもしずくの承認を取ってから．鍵を入れるのはしずくのマシンで．
- M3 までは，今のトンネル版も動かしておく．戻したいときにすぐ戻せる．

## 13. リスク

| リスク | どうするか |
| --- | --- |
| 無料枠の CPU 10 ms をこえる | 点数づけを D1 に任せる．同期を小さく分ける．続くなら有料にする（「9.」の目安） |
| Workspace AI Tools Addendum の読み方によって，作りの見直しが要る | Drive アダプターで差し替えられるようにする．M2 の前に Drive MCP を確かめる |
| 頼まれたという自己申告がうそ（プロンプトインジェクションなど） | 範囲を policy で絞る．前の版を `.trash/` に残す．毎日の一覧．段階2の許可 |
| Drive に条件つきの更新がなく，同時に書くと片方が消えるかもしれない | writer で1本にする．衝突したら別名で残す |
| 削除が両方向に伝わって，大事なものが消える | すぐには消さず `.trash/` に移す．本当に消すのはしずくだけ |
| Go 版と TypeScript 版がずれる | 正解データを CI で比べる |
| Google の鍵がもれる | 範囲を共有ドライブだけにする．Secrets に入れる．定期的に作り直す．もれたらすぐ鍵を消す |
| bot のトークンがもれる | bot ごとに分けて，そのトークンだけ止める．レート制限 |
| bot の Drive コネクタが，MCP を通さずに Drive を直接さわれる | bot のコネクタの範囲を絞る．大事な設定は Drive に置かず D1 に置く |
| 監査ログが増えて D1 の 500 MB に近づく | 監査用の D1 を分ける．Drive に書き出し済みの古いものから D1 を消す |
| Cloudflare や Google の障害 | 手元の Karte は Drive がなくても動く．索引は Drive から作り直せる |

## 14. 後でやること

- 個人の Drive の人への対応（OAuth 版の Drive アダプター）．
- 段階2の許可を作る画面（Karte の画面か，Cloudflare Access で守った管理ページ）．
- 意味で探す検索（Vectorize）．
- Ubuntu の手元の Karte での同期．

## 15. しずくに決めてほしいこと

1. **`hacksick.com` の Workspace のプランで共有ドライブが使えるか．** 使えるなら，テスト用の共有ドライブを1つ作ってもらいたい．
2. **`hacksick.com` のゾーンがある Cloudflare のアカウントに，Worker を置いてよいか．** Custom Domain は同じアカウントの中でつなぐ．
3. **作業の許可を，まず段階1（自己申告＋記録＋元に戻せる）で始めてよいか．** 頼まれて書ける範囲にするプロジェクトはどれか．
4. **今の決定ログの Drive 同期（`drive.appdata`）を，共有ドライブの `.karte/decision-log/` に寄せてよいか．**
5. **監査ログを共有ドライブに書き出すと，共有ドライブを見られる人には見える．それでよいか．** だめなら，別の共有ドライブに分ける．
6. **Addendum の読み方．** Drive MCP に寄せる前提で進めてよいか．

## 16. 出典（2026-11-30 と 2026-12-01 に確認）

- Cloudflare Workers の上限（無料のリクエスト，CPU，通信，cron の数）：https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare Workers の料金（Durable Objects，ログも同じページ）：https://developers.cloudflare.com/workers/platform/pricing/
- Cron Triggers（1分ごと，UTC）：https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Workers の言語：https://developers.cloudflare.com/workers/languages/
- Workers の Secrets：https://developers.cloudflare.com/workers/configuration/secrets/
- Workers の Custom Domains：https://developers.cloudflare.com/workers/configuration/routing/custom-domains/
- workers.dev：https://developers.cloudflare.com/workers/configuration/routing/workers-dev/
- CNAME 設定（部分設定）は Business 以上：https://developers.cloudflare.com/dns/zone-setups/partial-setup/
- WAF のレート制限：https://developers.cloudflare.com/waf/rate-limiting-rules/
- リモート MCP サーバーの作り方：https://developers.cloudflare.com/agents/guides/remote-mcp-server/
- D1 の料金：https://developers.cloudflare.com/d1/platform/pricing/
- D1 の上限：https://developers.cloudflare.com/d1/platform/limits/
- D1 が使える SQLite 拡張（FTS5）：https://developers.cloudflare.com/d1/sql-api/sql-statements/
- SQLite FTS5（trigram）：https://sqlite.org/fts5.html
- Durable Objects の料金：https://developers.cloudflare.com/durable-objects/platform/pricing/
- Durable Objects の上限：https://developers.cloudflare.com/durable-objects/platform/limits/
- KV の料金：https://developers.cloudflare.com/kv/platform/pricing/
- Queues の料金：https://developers.cloudflare.com/queues/platform/pricing/
- R2 の料金：https://developers.cloudflare.com/r2/pricing/
- Vectorize の料金：https://developers.cloudflare.com/vectorize/platform/pricing/
- Drive API の権限の種類：https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- `drive.file` でフォルダを選んでも中身は見えない（公式ではなく，開発者の報告）：https://stackoverflow.com/questions/79702574/selecting-a-folder-in-the-google-picker-with-the-drive-file-scope
- 共有ドライブとサービスアカウントの保存容量：https://developers.google.com/workspace/drive/api/guides/about-shareddrives
- 共有ドライブへの対応（`supportsAllDrives`）：https://developers.google.com/workspace/drive/api/guides/enable-shareddrives
- Drive のごみ箱は30日で消える：https://support.google.com/drive/answer/2375102
- Google OAuth（7日で切れる更新トークン，サーバーで人の鍵を使わない）：https://developers.google.com/identity/protocols/oauth2
- Drive の push 通知（channel の期限）：https://developers.google.com/workspace/drive/api/guides/push
- Drive API の上限：https://developers.google.com/workspace/drive/api/guides/limits
- Workspace API の Standard と Scaled，MCP の決まり：https://developers.google.com/workspace/guides/quota-usage-tiers
- Workspace AI Tools Addendum：https://workspace.google.com/terms/ai-tools/
- Workspace Updates の発表（2026-11）：https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html
- Drive v3 に条件つき更新がない件（公式ではない，M2 で確かめる）：https://stackoverflow.com/questions/79865579/is-raceless-optimistic-concurrency-possible-in-google-drive-v3-interface
- `hacksick.com` の DNS：`https://cloudflare-dns.com/dns-query?name=hacksick.com&type=NS` と `https://dns.google/resolve?name=karte.hacksick.com&type=A` で確認
