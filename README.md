# Karte v1.0

Markdownを正本に、CSVを@importで取り込み、ライブプレビューできるデスクトップアプリケーション。

## 概要

Karteは、Wails v2を使用して開発されたクロスプラットフォームのMarkdownエディターです。デスクトップアプリケーションとして、快適なMarkdown編集環境を提供します。

## 機能

- **Instagram Post lab**: 画像とキャプションを端末条件ごとに比較し，トリミング・JPEG出力・下書きJSONの保存に対応します．描画とCLI出力はKarte_rendererが担当します．[構成とCLI連携](architecture/INSTAGRAM_POST_LAB.md)を参照してください．

- **ライブプレビュー**: Markdownの編集と同時にリアルタイムでプレビューを表示
- **CSVインポート**: `@import`ディレクティブを使用してCSVファイルをMarkdownに取り込み
- **テーマ対応**: Light、Dark、High Contrastの3つのテーマをサポート
- **ファイル管理**: データフォルダー内の `content/` にあるMarkdownファイルをサイドバーで管理
- **クロスプラットフォーム**: Windows、macOS、Linuxで動作

## Instagram・コルクボード・会計

メイン画面のタブから，Instagram投稿シミュレーター，研究用コルクボード，会計を切り替えられます．会計は証憑の保存・OCR，仕訳の下書き／記帳，CSV取込，元帳・PL・BSに対応する検証実装です．詳細とOCR環境の設定は [ACCOUNTING_POC.md](ACCOUNTING_POC.md) を参照してください．会計データはKarteのデータフォルダー内の `data/accounting/` に保存します．

## インストール

### 前提条件

- Go 1.25.0（[go.mod](go.mod)を正本とする）
- Node.js 22.22.2（[.node-version](.node-version)を正本とする）
- Wails CLI v2（Go側のWails依存と同じバージョンを使います）

### Wails CLIのインストール

```bash
# リポジトリのルートで実行
wails_version="$(go list -m -f '{{.Version}}' github.com/wailsapp/wails/v2)"
go install "github.com/wailsapp/wails/v2/cmd/wails@${wails_version}"
```

### Windows 向けの設定

#### 埋め込みフォントの配置

埋め込みフォントとして`internal/pdf/fonts/NotoSansJP-Regular.ttf`を配置する。

PDF出力ではwkhtmltopdfを使用しません。Karte Rendererは明示設定、`PATH`、Windows標準の
インストール先の順にEdge／Chromeを探索します。通常のWindows 11では追加インストールは不要です。
詳細と診断方法は[Windowsガイド](windows.md)を参照してください。

### アプリケーションのビルド

マルチプラットフォーム用に`cmd/buildmatrix`を用意しています。`build/targets.json`に定義されたターゲット（デフォルト: Windows/macOS/Linux）をまとめて、あるいは個別にビルドできます。

```bash
# 依存関係も整える場合
go run ./cmd/buildmatrix --all --prep

# 特定ターゲットのみ
go run ./cmd/buildmatrix --targets windows
```

主なオプション:

- `--targets windows,linux` … `build/targets.json`内の名前で絞り込み
- `--all` … 全ターゲットを順番にビルド
- `--prep` … `go mod tidy`と`npm install`をビルド前に実行
- `--clean` … 各ターゲットの出力ディレクトリ（`dist/<name>`）を削除してから再生成

`build/targets.json`を編集すると、新しいターゲットの追加や環境変数（`GOOS`/`GOARCH`等）、出力先ディレクトリ、追加の`wails build`フラグを柔軟に設定できます。

## 使い方

### 開発モード

リポジトリのルートで以下を実行します。

```bash
wails dev
```

### 本番ビルド

本番向けは上記の`buildmatrix`コマンドを使用してください。ビルド結果はターゲットごとに`dist/<target name>`配下へ整理され、`build/bin`は毎回クリーンアップされるため、異なるOS成果物が混在しません。

### アプリケーションの使用

以下のファイルパスはデータフォルダーからの相対パスです。

1. **データフォルダーの準備**
   - 起動時にデータフォルダーを初期化します。保存先は[データフォルダー](#データフォルダー)を参照してください。
   - データフォルダー内の `content/` にMarkdownファイルを配置してください。

2. **ファイルの編集**
   - 新しい文書はツールバーの「新規」から作成
   - サイドバーから編集したいMarkdownファイルを選択
   - 左側のエディターでMarkdownを編集
   - 右側にリアルタイムでプレビューが表示されます
   - Ephyなどが追加・削除したファイルは，左上の「一覧を更新」で再起動せず反映できます．検索条件・選択中のファイル・未保存の編集内容は保持します．本文を読み直す場合は，一覧から対象ファイルを選び直してください．

3. **保存**
   - `Ctrl/Cmd+S`でファイルを保存
   - 保存後、自動的にサイトがビルドされます

4. **テーマの変更**
   - ツールバーの「Theme」セレクターからテーマを選択
   - Light、Dark、High Contrastが利用可能

5. **音声メモの取り込み**
   - アプリ画面に WAV / MP3 / M4A をドラッグ＆ドロップすると `data/audio/` に自動コピー
   - 取り込み状況は右上ステータスに表示されます

6. **文字起こし（ASR）**
   - `data/asr/config.json` を有効化してモデルパスを記入すると、取り込み直後に自動で文字起こし
   - 生成された Markdown は `content/transcripts/` 以下に保存され、音声ファイルへのリンクを含みます

### Karte Personal のノートを編集する

1. 「その他」→「Karte Personal の同期」で接続を設定し，「今すぐ同期」を押します．
2. 「ファイルで表示」を押すと，サイドバーの「Karte Personal」から同期済みのノートを検索して開けます．
3. 本文を編集し，`Ctrl/Cmd+S` で端末に保存します．タイトルは維持されます．Web 版にも反映するには，もう一度「今すぐ同期」を押します．

ノートは同期フォルダー内で直接編集します．`content/` へのコピーは作成しません．接続を切ると一覧から非表示になり，端末のファイルは残ります．

### RAG 評価

デスクトップの **Eval** タブで `Karte Context v1` とプロジェクト（`research` または `workspace`）を選び、Top K と「回答も評価する」を設定して実行します。評価にはバージョン固定の合成 Markdown 資料を使います。資料は実行ごとに一時領域へ作成するため、現在開いている Workspace やネットワーク接続は不要です。

結果には期待した資料の順位、ヒット率、平均逆順位（MRR）、権限・出典の検証結果が表示されます。回答を評価する場合は、最上位資料の抜粋と出典を照合します。`lexical-v1` の基準値は両プロジェクトで Top K = 1、ヒット率 100%、MRR 1.000 です。

同じ条件は Wails API の `RunRAGEval({ dataset: "karte-context-v1", project: "research", top_k: 1, with_answer: true })` で指定できます。 `go test ./internal/rageval` で再現性と権限・出典の回帰を検証できます。

#### Qdrant と埋め込みの PoC

Python 3.11 以降の仮想環境で `python -m pip install -r scripts/requirements-rag-poc.txt` を実行します。初回実行ではキャッシュへ埋め込みモデルを取得します。埋め込みは CPU 上で実行し、Qdrant クライアントのローカルモードで一時索引を作ります。入力はリポジトリに同梱された合成 Markdown と PDF です。

```text
go run ./cmd/karte-rag-eval --project research --top-k 1 --with-answer
python scripts/rag_poc.py --cache-dir dist/rag-models --top-k 1 eval --project research --with-answer
python scripts/rag_poc.py --cache-dir dist/rag-models --top-k 2 --reindex pdf "deliveries and visitors use the east entrance"
python -m unittest scripts.test_rag_poc
```

最初の2コマンドは同じデータセットと期待資料でヒット率、MRR、権限と出典を比較します。PDF 検索結果には原資料の SHA-256 と1始まりのページ番号が付きます。`--reindex` は一時索引を開き直せることを確認し、原資料から別の一時索引を再構築します。PoC はテキストが含まれる PDF を対象とします。[Qdrant のローカルモード](https://github.com/qdrant/qdrant-client#local-mode) · [FastEmbed](https://qdrant.github.io/fastembed/)

### ASR 設定手順

モデルと設定ファイルのパスはデータフォルダーからの相対パスです。

1. **モデルファイルの配置**
   - main／manual buildとWindows releaseでは`./scripts/fetch-asr-models.sh`が固定したsherpa-onnx release assetを取得し，archiveと3つのONNX fileをSHA-256で検証して初期templateへ配置
   - ローカルで配布成果物を作る場合も，build前に同じscriptを一度実行
   - Encoder/Decoder/Joiner 形式の Transducer モデル、または Zipformer CTC モデルを `data/asr/` などに配置

2. **設定ファイルの編集**
   - `data/asr/config.json` に以下を設定
     - `enabled`: `true`
     - `model.tokens` および各モデルファイルパス（相対パス可）
     - `sampleRate` は 16000 を推奨

3. **依存コマンド**
   - Windowsの正式配布ZIPにはFFmpegが同梱されます。開発ビルドでは`KARTE_FFMPEG_BINARY`、
     `FFMPEG_PATH`、または`PATH`で任意のFFmpegを指定できます

4. **実行フロー**
   - 音声ファイルをドロップすると `audio-imported` イベント→ASR開始
   - 文字起こし完了時に `audio-transcribed` イベント経由で通知され、自動的に Markdown が開きます

## プロジェクト構成

```text
Karte/
├── main.go         # Wailsの起動
├── app.go          # ファイル編集などのデスクトップ機能
├── frontend/       # 画面、TypeScript、テスト
├── internal/
│   ├── site/        # Markdownからのサイト生成
│   ├── canonical/   # 文書へのアクセス
│   ├── runtimepath/ # データフォルダーの解決
│   ├── contextcore/ # Personal Contextの処理
│   ├── decisionlog/ # 決定事項ログ
│   ├── ephyoutbox/  # Ephyとのファイルの受け渡し
│   ├── accounting/  # 会計
│   └── asr/         # 文字起こし
├── cmd/             # ビルド、MCP、評価などのコマンド
├── architecture/    # 設計文書と判断の記録
├── schemas/         # 連携データのスキーマ
├── templates/       # 配布時に使う初期データと設定
├── build/           # ビルド対象の定義（targets.json）
└── wails.json       # Wailsの設定
```

### データフォルダー

配布版の既定の保存先は次のとおりです。

- macOS は `~/Library/Application Support/Karte/karte_data` です。引き継ぎと起動時の案内については [macOS での使い方](macos.md) を参照してください。
- Windows は `%LOCALAPPDATA%\Karte\karte_data` です。
- Linux はアプリの隣にある `karte_data/` です。

保存先は、環境変数 `KARTE_DATA_DIR`、開発用フォルダー、アプリの隣の `.karte-data-dir`、上記の既定値の順に選びます。開発用フォルダーは、実行ファイルが `build/bin/` にあり、起動時の作業ディレクトリに `karte_data/` がある場合に使います。Ephy同梱版では、`.karte-data-dir` を使って手動での再起動後も同じ保管庫を開きます。

アプリの中や macOS が起動時に使う一時的な場所を `.karte-data-dir` が指している場合は、既定の保存先を使います。`KARTE_DATA_DIR` で明示した場合は、指定した場所を使います。

以下は実行時のデータフォルダーの中に作られます。配布用の初期データは [templates/karte_data_template](templates/karte_data_template) にあります。

起動時に配布テンプレートの版を確認し、版が変わったときはファイルのハッシュを比べて差分だけを適用します。この版への初回起動では、既存のファイルをそのまま残し、足りないファイルだけを追加します。その後も、`content/`、`data/audio/`、`data/asr/config.json` と、ユーザーが編集したファイルは上書きしません。

- `content/` に文書の正本となるMarkdownを置きます。
- `data/` にCSV、音声、画像などを置きます。
- `themes/default/` にレイアウトやCSSを置きます。
- `public/` に生成したHTMLを出力します。
- `.mdsys/` に索引やEphyの受け渡しデータなどを保存します。

## キーボードショートカット

- `Ctrl/Cmd+S` で編集中のファイルを保存します。
- PDFを表示しているときは、入力欄からフォーカスを外すと左右の矢印キーでページを移動できます。

## 開発者向け情報

Karte v1.0.0の公開可否は，[v1.0 release criteria](RELEASE_CRITERIA_V1.md)の
機能，安全，互換性，配布，rollback gateで判定する．Required gateが1件でも
`FAIL`または`BLOCKED`なら公開しない．

### アーキテクチャ

- **バックエンド**はGoとWails v2で動きます。WailsがGoのメソッドとイベントを画面につなぎます。静的サイトのHTMLはKarte Rendererで生成します。
- **フロントエンド**はTypeScriptとHTML/CSSで画面を構成し、Viteでビルドします。デスクトップ版には、ビルドした `frontend/dist/` が実行ファイルに組み込まれます。
- **文書とデータ**の正本はデータフォルダーのMarkdownです。CSV、音声、索引なども同じフォルダーで管理します。設計文書はリポジトリの [architecture/](architecture/) にあります。

GoとNode.jsのバージョンは、それぞれ [go.mod](go.mod) と [.node-version](.node-version) に合わせます。Wailsはv2を使い、依存とCLIのバージョンをそろえます。READMEや設計文書には、秘密情報、認証情報、本番データ、実環境の `policy.json` の内容を書きません。

関連文書

- 決定事項ログの仕様。[決定事項ログ v0.2](architecture/KARTE_DECISION_LOG_V0_2.md)
- 許可された文書をAIから検索・閲覧するための接続手順。Workspaceの文書を共有するには `karte-mcp --shared-context` の明示指定が必要です。[ChatGPT／Grok MCP接続ガイド](architecture/CHATGPT_GROK_KARTE_MCP_QUICKSTART.md)
- ブラウザ版 Karte を MCP と同じ Worker で動かす手順です．D1 の索引と検索を共有し，公開も同じ CI で行います．[Google ログインの手順](architecture/KARTE_WEB_GOOGLE_LOGIN.md)
- Ephyの候補を確認し、採用した内容をMarkdownに反映する手順と障害回復。[KarteとEphyのoutbox仕様](architecture/KARTE_EPHY_OUTBOX.md)
- 設計上の判断と理由。[ADR一覧](architecture/adr/README.md)

### テストの実行と推奨フロー

1. **Go**のテストをリポジトリのルートで実行します。初回は、Goが埋め込む `frontend/dist/` を作るためにフロントエンドをビルドします。
   ```bash
   npm --prefix frontend ci
   VITE_USE_WAILS_STUBS=true npm --prefix frontend run build
   go test ./...
   ```
2. **フロントエンド**の型チェックとVitestを実行します。依存関係は手順1の `npm ci` で準備します。
   ```bash
   cd frontend
   npm run typecheck
   npm test -- --run
   ```
3. **Playwright**でブラウザーのE2Eテストを実行します。引き続き `frontend/` で実行します。通常のE2E設定では、Wailsの代わりにテスト用のスタブを使ってViteを起動します。
   ```bash
   npx playwright install --with-deps chromium
   npm run e2e
   ```

推奨フローは「Go → Node → Playwright」の順で、ユニットテストから E2E まで段階的に確認します。バックエンドとフロントエンドでインターフェイスが変わった場合、該当レイヤーのテストを優先的に更新してから次の層へ進めます。

### テスト命名規約とモック指針

- **命名**: Goは `Test<対象>`、Node/Playwrightは `<機能名>.<シナリオ>.spec.(ts|js)` または `test.(ts|js)` として、対象機能と期待シナリオが分かる名前にします。
- **モック**: 外部I/O（ファイル、ネットワーク、ブラウザAPI、OSコール）はモックし、副作用を遮断します。ユニットテストではモックをデフォルトとし、E2Eは実サービスを模したテストデータを用意する形で最小限にとどめます。
- **共有ヘルパー**: モックやテストデータの共通化は各レイヤーの `internal`/`__tests__`/`tests` ディレクトリを利用し、テストコードからのみ参照されるようにします。

### 新規機能のチェックリスト

- [ ] Go・Node・Playwright の推奨フローに沿ってテストを追加／更新した
- [ ] テスト名が対象とシナリオを示す命名規約に従っている
- [ ] 外部依存をモックし、副作用を遮断した（必要なE2Eのみ実サービスに近いデータを利用）
- [ ] 追加したモック／テストヘルパーが共有ディレクトリに整理されている

### カスタマイズ

- テーマの追加: `frontend/src/ui.css`のCSS変数を編集
- 機能の追加: `app.go`にWailsバインディングメソッドを追加
- UIの変更: `frontend/index.html`と`frontend/src/main.ts`を編集

## ライセンス

Copyright © 2024, kirimine170

## サポート

問題や機能要望がある場合は、GitHubのIssuesでお知らせください。
