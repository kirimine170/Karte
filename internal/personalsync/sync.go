package personalsync

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"time"

	"karte/internal/canonical"

	"github.com/google/uuid"
)

type Result struct {
	At            string   `json:"at"`
	Pulled        int      `json:"pulled"`
	Pushed        int      `json:"pushed"`
	LocalDeleted  int      `json:"localDeleted"`
	RemoteDeleted int      `json:"remoteDeleted"`
	Conflicts     []string `json:"conflicts"`
	Error         string   `json:"error,omitempty"`
}

type run struct {
	*workspace
	client
	ctx    context.Context
	result Result
}

func synchronize(ctx context.Context, dir string, c client) error {
	root, err := openAccount(dir, c.connection, true)
	if err != nil {
		return err
	}
	defer root.Close()

	return canonical.WithRootWriter(root, func(fs *canonical.Writer) error {
		data, err := loadState(fs)
		if err != nil {
			return err
		}
		r := run{workspace: &workspace{root: root, fs: fs, data: data}, client: c, ctx: ctx}
		err = r.sync()
		if err != nil && r.data.Pending != nil {
			err = errors.Join(err, r.recoverMove())
		}
		r.result.At = time.Now().UTC().Format(time.RFC3339)
		if err != nil {
			r.result.Error = err.Error()
		}
		r.data.Last = &r.result
		return r.save()
	})
}

func (r *run) sync() error {
	files, err := r.files()
	if err != nil {
		return err
	}
	if err := r.recoverMove(); err != nil {
		return err
	}
	remote, err := r.list(r.ctx)
	if err != nil {
		return err
	}
	claimed := make(map[string]bool)
	for _, id := range slices.Sorted(maps.Keys(r.data.Docs)) {
		link := r.data.Docs[id]
		folded := strings.ToLower(link.Path)
		if name := files[folded]; name != "" {
			link.Path = name
		} else {
			// Reserve the path even when the file disappeared.
			files[folded] = link.Path
		}
		claimed[folded] = true
		if err := r.reconcile(id, link, remote[id].UpdatedAt, false); err != nil {
			return fmt.Errorf("「%s」 %w", link.Path, err)
		}
		delete(remote, id)
	}
	for _, id := range slices.Sorted(maps.Keys(remote)) {
		doc, err := r.client.read(r.ctx, id)
		if errors.Is(err, errMissing) {
			continue
		}
		if err != nil {
			return err
		}
		name := pulledName(doc, files)
		folded := strings.ToLower(name)
		files[folded], claimed[folded] = name, true
		link := entry{Path: name, UpdatedAt: doc.UpdatedAt, Hash: doc.note.hash(), Pulling: true}
		if err := r.record(id, link); err != nil {
			return err
		}
		if err := r.pull(doc, name, localNote{}); err != nil {
			return fmt.Errorf("「%s」 %w", name, err)
		}
	}
	for _, folded := range slices.Sorted(maps.Keys(files)) {
		if claimed[folded] {
			continue
		}
		name := files[folded]
		local, err := r.workspace.read(name)
		if err == nil && local.exists() {
			err = r.create(uuid.NewString(), name, local, false)
		}
		if err != nil {
			return fmt.Errorf("「%s」 %w", name, err)
		}
	}
	return nil
}

func (r *run) record(id string, link entry) error {
	r.data.Docs[id] = link
	r.data.Pending = nil
	return r.save()
}

func (r *run) untrack(id string) error {
	delete(r.data.Docs, id)
	r.data.Pending = nil
	return r.save()
}

func (r *run) reconcile(id string, link entry, listed string, retry bool) error {
	local, err := r.workspace.read(link.Path)
	if err != nil {
		return err
	}
	// Windows cannot flush directory entries. A missing file could be a lost pull.
	restoreMissing := runtime.GOOS == "windows" && !local.exists()
	if link.UpdatedAt != "" && listed == link.UpdatedAt && !link.Pulling && !restoreMissing {
		return r.sameVersion(id, link, local, retry)
	}
	// Confirm missing entries and fetch changed documents before any local write.
	doc, err := r.client.read(r.ctx, id)
	if errors.Is(err, errMissing) {
		return r.remoteMissing(id, link, local, retry)
	}
	if err != nil {
		return err
	}
	if !local.exists() {
		if !link.Pulling && !restoreMissing && doc.note.hash() == link.Hash {
			link.UpdatedAt = doc.UpdatedAt
			return r.sameVersion(id, link, local, retry)
		}
		if !link.Pulling {
			r.result.Conflicts = append(r.result.Conflicts, link.Path+"（Personal から戻しました）")
		}
		return r.pull(doc, link.Path, local)
	}
	localHash, remoteHash := local.note.hash(), doc.note.hash()
	if localHash == remoteHash {
		if link.Pulling {
			// A previous pull may have installed the link without flushing it.
			if err := r.fs.SyncDir("notes"); err != nil {
				return err
			}
		}
		return r.record(id, entry{Path: link.Path, UpdatedAt: doc.UpdatedAt, Hash: remoteHash})
	}
	if link.UpdatedAt == "" {
		// The first POST may have succeeded before its response was lost.
		if remoteHash != link.Hash {
			return r.copyConflict(doc, link.Path)
		}
		link.UpdatedAt = doc.UpdatedAt
		return r.sameVersion(id, link, local, retry)
	}
	if localHash == link.Hash {
		return r.pull(doc, link.Path, local)
	}
	if !link.Pulling && remoteHash == link.Hash {
		link.UpdatedAt = doc.UpdatedAt
		return r.sameVersion(id, link, local, retry)
	}
	return r.copyConflict(doc, link.Path)
}

func (r *run) remoteMissing(id string, link entry, local localNote, retry bool) error {
	if !local.exists() {
		return r.untrack(id)
	}
	if link.UpdatedAt == "" {
		return r.create(id, link.Path, local, retry)
	}
	if local.note.hash() != link.Hash || link.Pulling {
		r.result.Conflicts = append(r.result.Conflicts, link.Path+"（Personal で削除されました）")
		return nil
	}
	if err := r.replace(link.Path, local.rawHash, nil); err != nil {
		return err
	}
	r.result.LocalDeleted++
	return r.untrack(id)
}

func (r *run) sameVersion(id string, link entry, local localNote, retry bool) error {
	if local.exists() && local.note.hash() == link.Hash {
		return r.recordIfChanged(id, link)
	}
	if err := r.check(link.Path, local.rawHash); err != nil {
		return err
	}
	if !local.exists() {
		err := r.request(r.ctx, http.MethodDelete, id, "", version{UpdatedAt: link.UpdatedAt}, nil)
		if errors.Is(err, errConflict) || errors.Is(err, errMissing) {
			return r.retry(id, link, retry)
		}
		if err != nil {
			return err
		}
		r.result.RemoteDeleted++
		if err := r.check(link.Path, ""); err != nil {
			return err
		}
		return r.untrack(id)
	}
	saved, err := r.client.write(r.ctx, http.MethodPut, id, local.note, link.UpdatedAt)
	if errors.Is(err, errConflict) || errors.Is(err, errMissing) {
		return r.retry(id, link, retry)
	}
	if err != nil {
		return err
	}
	return r.pushed(saved, link.Path, local)
}

func (r *run) recordIfChanged(id string, link entry) error {
	if r.data.Docs[id] == link {
		return nil
	}
	return r.record(id, link)
}

func (r *run) retry(id string, link entry, retried bool) error {
	if retried {
		return errConflict
	}
	return r.reconcile(id, link, "", true)
}

func (r *run) create(id, name string, local localNote, retried bool) error {
	link := entry{Path: name, Hash: local.note.hash()}
	if err := r.check(name, local.rawHash); err != nil {
		return err
	}
	if err := r.recordIfChanged(id, link); err != nil {
		return err
	}
	saved, err := r.client.write(r.ctx, http.MethodPost, id, local.note, "")
	if errors.Is(err, errConflict) {
		return r.retry(id, link, retried)
	}
	if err != nil {
		return err
	}
	return r.pushed(saved, name, local)
}

func (r *run) pushed(saved version, path string, local localNote) error {
	r.result.Pushed++
	if err := r.record(saved.ID, entry{Path: path, Hash: local.note.hash(), UpdatedAt: saved.UpdatedAt}); err != nil {
		return err
	}
	return r.check(path, local.rawHash)
}

func (r *run) pull(doc document, path string, local localNote) error {
	if err := r.replace(path, local.rawHash, markdown(doc.note)); err != nil {
		return err
	}
	r.result.Pulled++
	return r.record(doc.ID, entry{Path: path, Hash: doc.note.hash(), UpdatedAt: doc.UpdatedAt})
}

func (r *run) copyConflict(doc document, path string) error {
	copyPath, err := r.conflict(doc)
	if err != nil {
		return err
	}
	r.result.Conflicts = append(r.result.Conflicts, path+" → "+copyPath)
	return nil
}
