package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
	"karte/internal/ephyoutbox"
	"karte/internal/inbox"

	"github.com/stretchr/testify/require"
)

func putInboxProposal(t *testing.T, root string, proposal ephyoutbox.Proposal) {
	t.Helper()
	payload, err := json.Marshal(proposal)
	require.NoError(t, err)
	writePendingPayload(t, root, payload)
}

func TestInboxReceivesAndRecoversReceipt(t *testing.T) {
	app, root := newEphyTestApp(t)
	proposal := writePendingFixture(t, root, "consultation-proposal.json")
	store, err := ephyoutbox.NewStore(root)
	require.NoError(t, err)
	app.ephyWriteReceipt = func(*ephyoutbox.Store, ephyoutbox.Receipt) error {
		return errors.New("synthetic receipt failure")
	}
	require.Error(t, app.processInbox())
	items, err := app.ListInbox()
	require.NoError(t, err)
	require.Len(t, items, 1)
	id := items[0].ID

	app.ephyWriteReceipt = nil
	require.NoError(t, app.processInbox())
	require.NoError(t, app.processInbox())
	item, err := app.ReadInboxItem(id)
	require.NoError(t, err)
	require.Equal(t, proposal.ProposedBody, item.Body)
	require.Equal(t, "ephy", item.From.ID)
	require.Equal(t, true, item.Metadata["untrusted"])
	require.Len(t, item.Events, 1)
	require.Equal(t, "received", item.Events[0].Type)
	require.Len(t, item.Metadata["attachments"], len(proposal.SourceRefs))

	receipt, err := store.ReadReceipt(proposal.CandidateID)
	require.NoError(t, err)
	require.NotNil(t, receipt)
	require.NoError(t, receipt.Validate())
	require.Equal(t, "1.1", receipt.SchemaVersion)
	require.Equal(t, "accepted", receipt.Result)
	require.Equal(t, "受信箱に入れました", *receipt.Message)
	require.Equal(t, item.Path, *receipt.RelativePath)
	require.True(t, inbox.IsPath(item.Path))
	raw, err := os.ReadFile(filepath.Join(root, item.Path))
	require.NoError(t, err)
	require.Equal(t, canonical.Hash(raw), *receipt.ResultingSHA256)
	require.NoFileExists(t, filepath.Join(root, ".mdsys/ephy/outbox/pending", proposal.CandidateID+".json"))
	require.FileExists(t, filepath.Join(root, ".mdsys/ephy/outbox/accepted", proposal.CandidateID+".json"))

	require.NoError(t, app.MarkInboxRead(id, true))
	require.NoError(t, app.MarkInboxRead(id, false))
	require.NoError(t, app.TrashInboxItem(id))
	items, err = app.ListInbox()
	require.NoError(t, err)
	require.Empty(t, items)
	trash, err := app.ListInboxTrash()
	require.NoError(t, err)
	require.Len(t, trash, 1)
	require.Equal(t, id, trash[0].ID)
	require.True(t, trash[0].State.Trashed)
	require.Empty(t, trash[0].Body)
	require.Nil(t, trash[0].Metadata)
	require.Nil(t, trash[0].Events)

	require.NoError(t, app.RestoreInboxItem(id))
	trash, err = app.ListInboxTrash()
	require.NoError(t, err)
	require.Empty(t, trash)
	item, err = app.ReadInboxItem(id)
	require.NoError(t, err)
	require.False(t, item.State.Read)
	require.False(t, item.State.Trashed)
	require.Equal(t, []string{"received", "read", "unread", "trashed", "restored"}, inboxEventTypes(item))
	require.Equal(t, item.Events[2].At, item.State.ReadAt)
	require.Equal(t, item.Events[4].At, item.State.TrashedAt)
	statesRaw, err := os.ReadFile(filepath.Join(root, ".mdsys/inbox/state.json"))
	require.NoError(t, err)
	var states map[string]inbox.State
	require.NoError(t, json.Unmarshal(statesRaw, &states))
	require.Equal(t, item.State, states[id])

	require.NoError(t, app.BuildSite())
	require.NoDirExists(t, filepath.Join(root, "public/inbox"))
	require.Error(t, app.authorizeDocumentExport(item.Path))
	service, err := contextcore.NewService(root)
	require.NoError(t, err)
	_, err = service.ResourceByRelativePath(item.Path)
	require.Error(t, err)
	require.Contains(t, app.GetFileList()[0].SearchText, proposal.ProposedBody)
}

func inboxEventTypes(item inbox.Item) []string {
	types := make([]string, 0, len(item.Events))
	for _, event := range item.Events {
		types = append(types, event.Type)
	}
	return types
}

func TestInboxLeavesProposalsInReview(t *testing.T) {
	for _, scenario := range []string{"sensitivity", "policy", "sender"} {
		t.Run(scenario, func(t *testing.T) {
			app, root := newEphyTestApp(t)
			_, proposal := readProposalFixture(t, "create-proposal.json")
			writeConfig := func(path, data string) {
				name := filepath.Join(root, path)
				require.NoError(t, os.MkdirAll(filepath.Dir(name), 0700))
				require.NoError(t, os.WriteFile(name, []byte(data), 0600))
			}
			switch scenario {
			case "sensitivity":
				proposal.Sensitivity = "confidential"
			case "policy":
				writeConfig(".mdsys/context/v1/policy.json", `{"protocol_version":"1.0","actors":{}}`)
			case "sender":
				writeConfig(".mdsys/inbox/config.json", `{"senders":{"ephy":"review"}}`)
			}
			putInboxProposal(t, root, proposal)
			require.NoError(t, app.processInbox())
			items, err := app.ListInbox()
			require.NoError(t, err)
			require.Empty(t, items)
			store, err := ephyoutbox.NewStore(root)
			require.NoError(t, err)
			_, err = store.ReadPending(proposal.CandidateID)
			require.NoError(t, err)
			receipt, err := store.ReadReceipt(proposal.CandidateID)
			require.NoError(t, err)
			require.Nil(t, receipt)
			audits, err := filepath.Glob(filepath.Join(root, ".mdsys/context/v1/audit/*.json"))
			require.NoError(t, err)
			var audited bool
			for _, path := range audits {
				raw, err := os.ReadFile(path)
				require.NoError(t, err)
				require.NotContains(t, string(raw), proposal.ProposedBody)
				audited = audited || strings.Contains(string(raw), `"operation": "intake"`)
			}
			require.True(t, audited)
		})
	}
}

func TestInboxFilesClearPlacementAndReturnsMatchingFile(t *testing.T) {
	app, root := newEphyTestApp(t)
	require.NoError(t, app.initializeGitRepository())
	proposal := writePendingFixture(t, root, "create-proposal.json")
	app.ephyWriteReceipt = func(*ephyoutbox.Store, ephyoutbox.Receipt) error {
		return errors.New("synthetic receipt failure")
	}
	require.Error(t, app.processInbox())
	app.ephyWriteReceipt = nil
	require.NoError(t, app.processInbox())
	items, err := app.ListInbox()
	require.NoError(t, err)
	require.Len(t, items, 1)
	item, err := app.ReadInboxItem(items[0].ID)
	require.NoError(t, err)
	require.Equal(t, "filed", item.State.Status)
	require.Equal(t, []string{"received", "filed"}, inboxEventTypes(item))
	filed := item.Events[1]
	require.True(t, filed.Auto)
	store, err := ephyoutbox.NewStore(root)
	require.NoError(t, err)
	receipt, err := store.ReadReceipt(proposal.CandidateID)
	require.NoError(t, err)
	require.Equal(t, filed.Path, *receipt.RelativePath)
	require.Equal(t, filed.SHA256, *receipt.ResultingSHA256)
	_, err = app.vcs.GetFileHash(filed.Path, "")
	require.NoError(t, err)
	_, err = app.vcs.GetFileHash(item.Path, "")
	require.Error(t, err)
	target := filepath.Join(root, filed.Path)
	original, err := os.ReadFile(target)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(target, []byte("synthetic edit"), 0600))
	require.ErrorIs(t, app.ReturnToInbox(item.ID), canonical.ErrConflict)
	require.FileExists(t, target)
	unchanged, err := app.ReadInboxItem(item.ID)
	require.NoError(t, err)
	require.Equal(t, item.Events, unchanged.Events)
	require.NoError(t, os.WriteFile(target, original, 0600))
	require.NoError(t, app.ReturnToInbox(item.ID))
	require.NoError(t, app.ReturnToInbox(item.ID))
	require.NoFileExists(t, target)
	_, err = app.vcs.GetFileHash(filed.Path, "")
	require.Error(t, err)
	returned, err := app.ReadInboxItem(item.ID)
	require.NoError(t, err)
	require.Equal(t, "inbox", returned.State.Status)
	require.Equal(t, []string{"received", "filed", "returned"}, inboxEventTypes(returned))
	require.Equal(t, proposal.ProposedBody, returned.Body)
}

func TestInboxReceivesAppendWithoutApplyingIt(t *testing.T) {
	app, root := newEphyTestApp(t)
	target, original := writeAppendTarget(t, root)
	proposal := writePendingPayload(t, root, appendProposalWithHash(t, original))
	require.NoError(t, app.processInbox())
	items, err := app.ListInbox()
	require.NoError(t, err)
	require.Len(t, items, 1)
	item, err := app.ReadInboxItem(items[0].ID)
	require.NoError(t, err)
	require.Equal(t, "inbox", item.State.Status)
	require.Equal(t, proposal.ProposedBody, item.Body)
	after, err := os.ReadFile(target)
	require.NoError(t, err)
	require.Equal(t, original, after)
}

func TestInboxReceivesAppendWithOnlyFrontmatter(t *testing.T) {
	app, root := newEphyTestApp(t)
	target, original := writeAppendTarget(t, root)
	_, proposal := readProposalFixture(t, "append-proposal.json")
	base := canonical.Hash(original)
	proposal.BaseSHA256 = &base
	proposal.ProposedBody = ""
	putInboxProposal(t, root, proposal)

	require.NoError(t, app.processInbox())
	items, err := app.ListInbox()
	require.NoError(t, err)
	require.Len(t, items, 1)
	item, err := app.ReadInboxItem(items[0].ID)
	require.NoError(t, err)
	require.Empty(t, item.Body)
	require.Equal(t, proposal.Operation, item.Metadata["operation"])
	require.Equal(t, *proposal.TargetDocID, item.Metadata["target_doc_id"])
	require.Equal(t, *proposal.TargetRelativePath, item.Metadata["target_relative_path"])
	require.Equal(t, base, item.Metadata["base_sha256"])
	require.Equal(t, proposal.ProposedFrontmatter, item.Metadata["proposed_frontmatter"])
	after, err := os.ReadFile(target)
	require.NoError(t, err)
	require.Equal(t, original, after)
}

func TestRenameKeepsInboxMessageAndHash(t *testing.T) {
	app, root := newEphyTestApp(t)
	target, _ := writeAppendTarget(t, root)
	oldPath, err := filepath.Rel(root, target)
	require.NoError(t, err)
	oldPath = filepath.ToSlash(oldPath)
	newPath := strings.TrimSuffix(oldPath, ".md") + "-renamed.md"
	_, proposal := readProposalFixture(t, "consultation-proposal.json")
	proposal.ProposedBody = "[合成の文書](" + oldPath + ")\n"
	putInboxProposal(t, root, proposal)

	app.ephyWriteReceipt = func(*ephyoutbox.Store, ephyoutbox.Receipt) error {
		return errors.New("synthetic receipt failure")
	}
	require.Error(t, app.processInbox())
	items, err := app.ListInbox()
	require.NoError(t, err)
	require.Len(t, items, 1)
	before, err := app.ReadInboxItem(items[0].ID)
	require.NoError(t, err)
	path := filepath.Join(root, before.Path)
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	hash := canonical.Hash(raw)
	require.Equal(t, hash, before.Events[0].After)

	ref := filepath.Join(root, "content", "reference.md")
	require.NoError(t, os.WriteFile(ref, []byte(proposal.ProposedBody), 0600))
	require.NoError(t, app.RenameFile(oldPath, newPath))
	updated, err := os.ReadFile(ref)
	require.NoError(t, err)
	require.Equal(t, "[合成の文書]("+strings.TrimPrefix(newPath, "content/")+")\n", string(updated))
	after, err := app.ReadInboxItem(before.ID)
	require.NoError(t, err)
	require.Equal(t, proposal.ProposedBody, after.Body)
	raw, err = os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, hash, canonical.Hash(raw))
	require.Equal(t, hash, after.Events[0].After)

	app.ephyWriteReceipt = nil
	require.NoError(t, app.processInbox())
	store, err := ephyoutbox.NewStore(root)
	require.NoError(t, err)
	receipt, err := store.ReadReceipt(proposal.CandidateID)
	require.NoError(t, err)
	require.NotNil(t, receipt)
	require.Equal(t, "accepted", receipt.Result)
	require.Equal(t, &hash, receipt.ResultingSHA256)
}

func TestInboxFilesPrivateAgentDecision(t *testing.T) {
	app, root := newEphyTestApp(t)
	settings := decisionlog.Settings{Businesses: map[string]string{"workshop": "工作室"}, Decider: decisionlog.Reviewer}
	draft, err := (decisionlog.AgentProposal{
		Business: "workshop", Date: "2026-09-01", Content: "合成の決定候補",
		Source: decisionlog.Source{URL: "https://example.invalid/summary", SHA256: strings.Repeat("a", 64)},
	}).Draft(settings, time.Now())
	require.NoError(t, err)
	draft.Version, draft.Title = decisionlog.Version2, "合成の件名"
	draft.Owner = &decisionlog.MemberRef{Name: "Synthetic bot"}
	draft.ProposedBy = draft.Owner
	draft.Attribution = decisionlog.SelfDeclared
	draft.CreatedAt = draft.UpdatedAt
	draft.Approval = &decisionlog.Approval{State: decisionlog.Unapproved}
	store, err := ephyoutbox.NewStore(root)
	require.NoError(t, err)
	require.NoError(t, canonical.WithWriter(root, func(w *canonical.Writer) error {
		data, err := json.Marshal(settings)
		if err != nil {
			return err
		}
		if err := w.Write(decisionlog.SettingsPath, data, 0600); err != nil {
			return err
		}
		policy := contextcore.DefaultPolicy()
		policy.Actors[decisionlog.AgentGrok] = contextcore.ActorPolicy{
			SensitivityCeiling: "internal", Projects: []string{"workshop"},
			ProvenanceTypes: []string{"meeting-summary"}, Capabilities: []contextcore.Capability{contextcore.CapabilityPropose},
		}
		data, err = json.Marshal(policy)
		if err != nil {
			return err
		}
		if err := w.Write(".mdsys/context/v1/policy.json", data, 0600); err != nil {
			return err
		}
		return decisionlog.QueueAgentProposal(w, store, draft, decisionlog.AgentGrok)
	}))
	app.ephyWriteReceipt = func(*ephyoutbox.Store, ephyoutbox.Receipt) error {
		return errors.New("synthetic receipt failure")
	}
	require.Error(t, app.processInbox())
	app.ephyWriteReceipt = nil
	require.NoError(t, app.processInbox())
	records, err := app.ListDecisionLog()
	require.NoError(t, err)
	require.Len(t, records, 1)
	require.Equal(t, draft.ID, records[0].ID)
	require.Equal(t, decisionlog.Open, records[0].Status)
	require.Equal(t, decisionlog.Unapproved, records[0].Approval.State)
	require.Equal(t, []string{decisionlog.Private}, records[0].VisibilityTags)
	items, err := app.ListInbox()
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, decisionlog.AgentGrok, items[0].From.ID)
	require.Equal(t, "filed", items[0].State.Status)
	require.NoError(t, app.ReturnToInbox(items[0].ID))
	records, err = app.ListDecisionLog()
	require.NoError(t, err)
	require.Empty(t, records)
}
