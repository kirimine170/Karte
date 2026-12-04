package foldersync

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
	"karte/internal/canonical"
	fm "karte/internal/frontmatter"
)

type tree struct {
	files   map[string]remoteFile
	dirs    map[string]remoteFile
	skipped map[string]bool
	names   map[string]string
}

func portableName(name string) bool {
	return name != "" && name != "." && name != ".." && filepath.IsLocal(name) &&
		utf8.ValidString(name) && !strings.ContainsAny(name, "/\\:\x00") &&
		strings.TrimRight(name, " .") == name
}

func ignored(name string) bool {
	lower := strings.ToLower(name)
	return lower == ".mdsys" || strings.HasPrefix(lower, ".karte-write-")
}

// Sharing a workspace across platforms requires a single spelling for each path.
func (t *tree) addName(name string) error {
	key := strings.ToLower(norm.NFC.String(name))
	if previous, ok := t.names[key]; ok && previous != name {
		return fmt.Errorf("同じ場所になる名前があります（%s、%s）", previous, name)
	}
	t.names[key] = name
	return nil
}

func (t *tree) walk(ctx context.Context, d *Drive, dir string, parent remoteFile, seen map[string]bool) error {
	children := map[string]bool{}
	return d.children(ctx, parent, func(file remoteFile) error {
		if !portableName(file.Name) {
			return fmt.Errorf("共有フォルダに使えない名前があります（%q）", file.Name)
		}
		if ignored(file.Name) {
			return nil
		}
		name := path.Join(dir, file.Name)
		if children[file.Name] || seen[file.ID] {
			return fmt.Errorf("Google Driveの共有フォルダに重複した項目があります（%s）", name)
		}
		children[file.Name], seen[file.ID] = true, true
		if err := t.addName(name); err != nil {
			return err
		}
		switch {
		case file.MIME == folderMIME:
			t.dirs[name] = file
			return t.walk(ctx, d, name, file, seen)
		case strings.HasPrefix(file.MIME, "application/vnd.google-apps.") || file.MIME == "":
			t.skipped[name] = true
		default:
			t.files[name] = file
		}
		return nil
	})
}

func (t *tree) localFiles(w *canonical.Writer, dir string, files map[string]bool) error {
	entries, err := w.Entries(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !portableName(entry.Name()) {
			return fmt.Errorf("共有フォルダに使えない名前があります（%q）", entry.Name())
		}
		if ignored(entry.Name()) {
			continue
		}
		name := path.Join(dir, entry.Name())
		if err := t.addName(name); err != nil {
			return err
		}
		if entry.IsDir() {
			if t.files[name].ID != "" || t.skipped[name] {
				return fmt.Errorf("ファイルとフォルダの名前が重なっています（%s）", name)
			}
			if err := t.localFiles(w, name, files); err != nil {
				return err
			}
		} else if entry.Type().IsRegular() {
			if t.dirs[name].ID != "" || t.skipped[name] {
				return fmt.Errorf("Google Driveに同じ名前の項目があります（%s）", name)
			}
			files[name] = true
		} else {
			return fmt.Errorf("共有フォルダに同期できない項目があります（%s）", name)
		}
	}
	return nil
}

func Sync(ctx context.Context, root string, target Target, account string, d *Drive) ([]string, error) {
	if !target.Enabled || target.Account != account {
		return nil, errors.New("共有フォルダを追加したGoogleアカウントで同期をオンにしてください")
	}
	if _, err := ParseFolder(target.Name, target.FolderID); err != nil {
		return nil, err
	}
	changed, err := syncTarget(ctx, root, &target, d)
	target.Error = ""
	if err != nil {
		target.Error = err.Error()
	} else {
		now := time.Now().UTC()
		target.LastSync = &now
	}
	saveErr := editTarget(root, target.Name, func(saved *Target) error {
		if saved.Account != account || saved.FolderID != target.FolderID || !saved.Enabled {
			return errors.New("同期中に共有フォルダの設定が変わりました")
		}
		saved.LastSync, saved.Conflicts, saved.ConflictFiles, saved.Error = target.LastSync, target.Conflicts, target.ConflictFiles, target.Error
		return nil
	})
	return changed, errors.Join(err, saveErr)
}

func syncTarget(ctx context.Context, root string, target *Target, d *Drive) ([]string, error) {
	var s state
	locals := map[string]bool{}
	t := tree{
		files: map[string]remoteFile{}, dirs: map[string]remoteFile{},
		skipped: map[string]bool{}, names: map[string]string{},
	}
	parent, err := d.folder(ctx, target.FolderID)
	if err != nil {
		return nil, err
	}
	t.dirs["."] = parent
	if err := t.walk(ctx, d, ".", parent, map[string]bool{parent.ID: true}); err != nil {
		return nil, err
	}
	err = canonical.WithWriter(root, func(w *canonical.Writer) error {
		if err := readJSON(w, statePath(target.Name), &s); err != nil {
			return err
		}
		if s.FolderID != target.FolderID || s.Account != target.Account || s.Files == nil {
			return errors.New("共有フォルダの同期記録を確認できません")
		}
		// A missing mirror is treated as an error to avoid trashing the whole
		// remote tree when the local directory was moved or detached.
		return w.WithSubtree(mirrorPath(target.Name), func(mirror *canonical.Writer) error {
			return t.localFiles(mirror, ".", locals)
		})
	})
	if err != nil {
		return nil, err
	}
	paths := map[string]bool{}
	for name := range s.Files {
		for _, component := range strings.Split(name, "/") {
			if !portableName(component) || ignored(component) {
				return nil, errors.New("共有フォルダの同期記録に使えないパスがあります")
			}
		}
		if err := t.addName(name); err != nil {
			return nil, err
		}
		paths[name] = true
	}
	for name := range locals {
		paths[name] = true
	}
	for name := range t.files {
		paths[name] = true
	}
	names := make([]string, 0, len(paths))
	for name := range paths {
		names = append(names, name)
	}
	slices.Sort(names)
	var changed []string
	for _, name := range names {
		if err = ctx.Err(); err != nil {
			break
		}
		old := s.Files[name]
		var next baseline
		var localChanged bool
		next, localChanged, err = t.reconcile(ctx, d, root, target.Name, name, old, locals[name])
		if err != nil {
			err = fmt.Errorf("%s: %w", name, err)
			break
		}
		if next == (baseline{}) {
			delete(s.Files, name)
		} else {
			s.Files[name] = next
		}
		if localChanged {
			changed = append(changed, path.Join(mirrorPath(target.Name), name))
		}
	}
	target.Conflicts, target.ConflictFiles = countConflicts(s), conflictFiles(s)
	saveErr := canonical.WithWriter(root, func(w *canonical.Writer) error {
		return writeJSON(w, statePath(target.Name), s)
	})
	return changed, errors.Join(err, saveErr)
}

func (t *tree) reconcile(ctx context.Context, d *Drive, root, slug, name string, old baseline, localExists bool) (baseline, bool, error) {
	var local []byte
	var localHash, remoteHash string
	file := t.files[name]
	parent := t.dirs[path.Dir(name)]
	withMirror := func(change func(*canonical.Writer) error) error {
		return canonical.WithWriter(root, func(w *canonical.Writer) error {
			return w.WithSubtree(mirrorPath(slug), change)
		})
	}
	if localExists {
		if err := withMirror(func(w *canonical.Writer) error {
			var err error
			local, err = w.ReadLimit(name, maxFileSize)
			return err
		}); err != nil {
			return old, false, err
		}
		if len(local) > maxFileSize {
			return old, false, errors.New("共有フォルダのファイルは128 MiBまで同期できます")
		}
		localHash = canonical.Hash(local)
	}
	var remote []byte
	loaded := false
	loadRemote := func() error {
		if loaded {
			return nil
		}
		if _, err := t.parent(ctx, d, path.Dir(name), false); err != nil {
			return err
		}
		var err error
		remote, err = d.download(ctx, file, parent.ID)
		if err != nil {
			return err
		}
		if file.Hash != "" && canonical.Hash(remote) != file.Hash {
			return errors.New("Google Driveのファイルの内容が同期中に変わりました")
		}
		loaded = true
		return nil
	}
	if file.ID != "" {
		remoteHash = file.Hash
		if remoteHash == "" {
			if err := loadRemote(); err != nil {
				return old, false, err
			}
			remoteHash = canonical.Hash(remote)
		}
	}

	if localHash == remoteHash {
		return baseline{ID: file.ID, Hash: localHash}, false, nil
	}
	localChanged, remoteChanged := localHash != old.Hash, remoteHash != old.Hash
	switch {
	case localChanged && remoteChanged:
		copyDir := path.Join(configDir, "conflicts", slug, canonical.Hash([]byte(name)), remoteHash)
		if file.ID == "" {
			copyDir = path.Join(copyDir, "deleted")
		} else if err := loadRemote(); err != nil {
			return old, false, err
		}
		err := canonical.WithWriter(root, func(w *canonical.Writer) error {
			if file.ID == "" {
				return w.Write(path.Join(copyDir, "削除.txt"), []byte(name+" はGoogle Driveで削除されました。\n"), 0600)
			}
			return w.Write(path.Join(copyDir, path.Base(name)), remote, 0600)
		})
		old.Conflict = true
		return old, false, err
	case localChanged:
		var err error
		parent, err = t.parent(ctx, d, path.Dir(name), localExists && file.ID == "")
		if err != nil {
			return old, false, err
		}
		var etag string
		if file.ID != "" {
			etag, err = d.unchanged(ctx, file, parent.ID)
		} else {
			err = freeName(ctx, d, parent, path.Base(name))
		}
		if err != nil {
			return old, false, err
		}
		if err := withMirror(func(w *canonical.Writer) error {
			current, err := w.CurrentHash(name)
			if err != nil {
				return err
			}
			if (current == nil && localExists) || (current != nil && *current != localHash) {
				return canonical.ErrConflict
			}
			return nil
		}); err != nil {
			return old, false, err
		}
		if localExists {
			id, err := d.uploadFile(ctx, parent, file, path.Base(name), local, etag)
			return baseline{ID: id, Hash: localHash}, false, err
		}
		return baseline{}, false, d.trash(ctx, file, etag)
	default:
		if file.ID == "" {
			err := withMirror(func(w *canonical.Writer) error {
				current, err := w.CurrentHash(name)
				if err != nil {
					return err
				}
				if current == nil || *current != localHash {
					return canonical.ErrConflict
				}
				return w.Remove(name)
			})
			return baseline{}, err == nil, err
		}
		if err := loadRemote(); err != nil {
			return old, false, err
		}
		if localExists && lostFrontMatter(name, local, remote) {
			// An editor such as Google Docs can flatten the header. Keep the local file
			// and the Drive copy side by side instead of replacing a good header.
			copyDir := path.Join(configDir, "conflicts", slug, canonical.Hash([]byte(name)), remoteHash)
			err := canonical.WithWriter(root, func(w *canonical.Writer) error {
				return w.Write(path.Join(copyDir, path.Base(name)), remote, 0600)
			})
			old.Conflict = true
			return old, false, err
		}
		var expected *string
		if localExists {
			expected = &localHash
		}
		err := withMirror(func(w *canonical.Writer) error {
			return w.WriteCAS(name, expected, remote, 0644)
		})
		return baseline{ID: file.ID, Hash: remoteHash}, err == nil, err
	}
}

// Recheck the ancestry before operating on an ID, which Drive allows users to move.
func (t *tree) parent(ctx context.Context, d *Drive, dir string, create bool) (remoteFile, error) {
	folder := t.dirs[dir]
	if dir == "." {
		return d.folder(ctx, folder.ID)
	}
	parent, err := t.parent(ctx, d, path.Dir(dir), create)
	if err != nil {
		return remoteFile{}, err
	}
	if folder.ID != "" {
		current, err := d.folder(ctx, folder.ID)
		if err == nil && (!hasParent(current, parent.ID) || current.Name != path.Base(dir)) {
			err = errors.New("同期中にGoogle Driveのフォルダが移動しました")
		}
		return current, err
	}
	if !create {
		return remoteFile{}, os.ErrNotExist
	}
	if err := freeName(ctx, d, parent, path.Base(dir)); err != nil {
		return remoteFile{}, err
	}
	folder, err = d.createFolder(ctx, parent, path.Base(dir))
	if err == nil {
		t.dirs[dir] = folder
	}
	return folder, err
}

func freeName(ctx context.Context, d *Drive, parent remoteFile, name string) error {
	return d.children(ctx, parent, func(file remoteFile) error {
		if strings.EqualFold(norm.NFC.String(file.Name), norm.NFC.String(name)) {
			return fmt.Errorf("同期中にGoogle Driveに同じ名前の項目ができました（%s）", name)
		}
		return nil
	})
}

// lostFrontMatter reports a Markdown file whose header was broken or replaced on the Drive side.
// Google Docs can flatten the header into one paragraph when it saves a .md file.
func lostFrontMatter(name string, local, remote []byte) bool {
	lower := strings.ToLower(name)
	if !strings.HasSuffix(lower, ".md") && !strings.HasSuffix(lower, ".markdown") {
		return false
	}
	before, _ := fm.ParseFrontMatter(string(local))
	if before == nil {
		return false
	}
	after, _ := fm.ParseFrontMatter(string(remote))
	return after == nil || (before.DocID != "" && after.DocID != before.DocID)
}
