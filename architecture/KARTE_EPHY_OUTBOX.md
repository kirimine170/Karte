# Karte–Ephy reviewed outbox V1.1

## 受信箱

v1 outbox は[受信箱](KARTE_INBOX.md)への自動受け取りが既定です。Karte は起動後と約5秒ごとに保留中の候補を確認します。置き場所がはっきりした候補は、手動採用と同じ保存処理でファイルします。機密度や設定などで要確認になった候補は、これまでのレビュー画面に残ります。

受け取り結果の形式は引き続き `schema_version: "1.1"` です。受信箱に入った場合も `result: accepted` を返します。`relative_path` は `content/inbox/` の下の `message.md`、`resulting_sha256` は保存したファイルのハッシュ、`message` は「受信箱に入れました」です。自動でファイルした場合は、今までの採用と同じ形式でファイル先を返します。要確認の候補には receipt を書きません。

## Review flow

Ephy atomically publishes proposal JSON to `KARTE_DATA_DIR/.mdsys/ephy/outbox/pending`．Karte's `Ephy候補` review opens validated candidates and displays operation，Karte-resolved target，placement reason and confidence，alternatives，`base_sha256`，source references，sensitivity，and either a complete create preview or an append diff．The reviewer can accept the original proposal，edit frontmatter／Markdown fragment and accept，or reject it．

自動受け取りの前、候補の表示前、採用の直前に[Personal Context privacy policy](adr/ADR-0004-personal-context-privacy-provenance-policy.md)を再評価する．Ephy actorには`propose`，local humanには`review` capabilityが必要である．appendはcanonical project／kind／sensitivityと一致しなければならず，append patchで`sensitivity`を変更できない．policy denialはtitle，body，path，tag，canonical documentの存在をUIへ返さない．

Karte checks the pending outbox every five seconds while the review dialog is closed．The top-bar action displays `Ephy候補 (N)` when validated pending proposals exist．Opening the dialog refreshes immediately，and background refresh is suspended while the reviewer is editing so a poll cannot overwrite reviewed frontmatter or body text．

For a local unpackaged acceptance build，run `bash scripts/build_local_app.sh` and start `build/bin/karte` with the intended `KARTE_DATA_DIR`．A compatible Wails CLI may instead create the packaged application with `wails build`．

Acceptance is the only path that calls Karte's existing `SaveFile` method．Create derives a deterministic Karte-owned `doc_id` from the unique candidate identity，then applies `content/projects/<project>/<kind>/<YYYY-MM>/<preferred_filename>`．A path owned by another `doc_id` receives `--<doc_id先頭8文字>` before `.md`，extending the prefix only on another collision．Append verifies `target_doc_id`，project，kind，and the SHA-256 of current canonical file bytes before appending the reviewed fragment at document end．A mismatch produces a conflict receipt and does not write canonical content．

## Placement and consultation

`project`，`kind`，`year_month`，confidence，and a path-safe filename candidate are mandatory．V1.1 kinds are `note`，`meeting`，`decision`，`plan`，`task`，`research`，`reference`，`report`，`person`，`organization`，and `journal`．Tags remain independent cross-directory search metadata．Cross-project people，organizations，and journals use the `master` project when Ephy and the user classify them that way．

Ephy may retain up to three project／kind alternatives．When classification is unresolved or a similar document may be a better append target，`consultation_required` is true and Ephy must ask the user before publication．Both Ephy and Karte reject unresolved proposals from the executable review path．Karte can store a consultation candidate as a message without applying its placement hint．

Ephy recommends append only when an exact `doc_id` match also agrees on project and kind and supplies the current canonical byte hash．A similar document without exact identity，or an identity whose content classification disagrees，requires consultation．No exact or similar match produces a create recommendation．

## Atomic processing and recovery

Proposal and receipt files are written on the same filesystem using a temporary file，flush，and rename．Karte records a short-lived transaction under `.mdsys/ephy/outbox/transactions` before saving．After `SaveFile` succeeds，the transaction records the resulting canonical SHA-256 before the receipt is attempted．

If receipt publication fails，leave the pending proposal and transaction in place，correct the storage failure，and retry the same `candidate_id` from Karte．Karte verifies the saved transaction against canonical bytes，writes the receipt，archives the proposal，and removes the transaction without calling `SaveFile` again．Do not manually copy the proposal into `content`，change the candidate ID，or delete the transaction while recovering．

Accepted proposals move to `accepted`，rejected proposals move to `rejected`，and receipts are stored in `receipts`．Conflict proposals retain their pending JSON for audit but are hidden from repeat review once the final conflict receipt exists．Ephy must submit a new candidate based on the new canonical hash．Move，rename，delete，and arbitrary-position patch operations remain disabled．

Invalid proposal files never reach `SaveFile`．Validation errors contain filename，candidate ID when safely available，and an error code，but never proposal body text．

## Halted experiment evidence extension v0.1

The existing V1.1 review, Personal Context, placement, acceptance, and recovery rules above remain authoritative．The experiment extension prepares a validated `kind=report` proposal and preserves synthetic or producer-supplied evidence under `.mdsys/ephy/experiments/<candidate_id>/`．It does not publish pending proposals, invoke workers, save canonical content, or approve a report．

See [the experiment contract](KARTE_EPHY_EXPERIMENT_REPORT_V01.md) for evidence integrity, immutable retries, and deterministic proposal dates．
