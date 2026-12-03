package googlesync

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"karte/internal/canonical"
	"karte/internal/inbox"
)

const inboxStatePrefix = "karte-inbox-state-v1-"

func syncInboxState(ctx context.Context, root string, drive driveStore) error {
	remote := make(inbox.SyncStates)
	seen := make(map[string]bool)
	var listed []driveFile
	err := drive.listFiles(ctx, drive.prefix, func(file driveFile) error {
		id, ok := strings.CutPrefix(file.Name, drive.prefix)
		if !ok {
			return nil
		}
		if !revisionIDPattern.MatchString(id) || file.ID == "" {
			return fmt.Errorf("受信箱の同期ファイル名が不正です")
		}
		listed = append(listed, file)
		return nil
	})
	if err != nil {
		return err
	}
	for _, file := range listed {
		id := strings.TrimPrefix(file.Name, drive.prefix)
		if seen[id] {
			continue
		}
		raw, err := drive.readFile(ctx, file.ID)
		if err != nil {
			return err
		}
		var snapshot inbox.SyncStates
		if canonical.Hash(raw) != id || json.Unmarshal(raw, &snapshot) != nil || snapshot == nil {
			return fmt.Errorf("受信箱の同期ファイルが不正です")
		}
		remote.Merge(snapshot)
		seen[id] = true
	}
	merged, err := (inbox.Store{Root: root}).MergeSyncState(remote)
	if err != nil || len(merged) == 0 {
		return err
	}
	raw, err := json.Marshal(merged)
	if err != nil {
		return err
	}
	if len(raw) > maxRevisionBytes {
		return fmt.Errorf("受信箱の状態が同期ファイルの上限を超えています")
	}
	id := canonical.Hash(raw)
	if !seen[id] {
		if err := drive.createFile(ctx, id, nil, raw); err != nil {
			return err
		}
	}
	for _, file := range listed {
		if strings.TrimPrefix(file.Name, drive.prefix) == id {
			continue
		}
		if err := drive.deleteFile(ctx, file.ID); err != nil {
			return err
		}
	}
	return nil
}
