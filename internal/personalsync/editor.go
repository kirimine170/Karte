package personalsync

import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"karte/internal/canonical"
)

// Editor paths are opaque IDs. Never resolve user input as a filesystem path.
const EditorPrefix = "karte-personal/"

type EditorNote struct {
	Path, Title, Body string
	ModTime           time.Time
}

var errUnavailable = errors.New("Personal のノートが見つかりません．接続と同期状態を確認してください．")

// Use the same account lock as Sync. Opening the editor must not create a
// missing notes directory or change the remote synchronization baseline.
func (s *Service) withEditor(dir string, visit func(*workspace, string) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.load(dir)
	if err != nil {
		return err
	}
	if conn.Key == "" {
		return errUnavailable
	}
	root, err := openAccount(dir, conn, false)
	if err != nil {
		return err
	}
	defer root.Close()
	return canonical.WithRootWriter(root, func(fs *canonical.Writer) error {
		data, err := loadState(fs)
		if err != nil {
			return err
		}
		if data.Pending != nil {
			return errors.New("中断した同期があります．もう一度同期してください．")
		}
		return visit(&workspace{root: root, fs: fs, data: data}, filepath.ToSlash(accountPath(conn)))
	})
}

func editorPath(account, id string) string {
	return EditorPrefix + canonical.Hash([]byte(account+"\n"+id)) + ".md"
}

func (s *Service) EditorNotes(dir string) ([]EditorNote, error) {
	// A workspace that has never synced needs no keychain access.
	if _, err := os.Lstat(filepath.Join(dir, "karte-personal")); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var notes []EditorNote
	err := s.withEditor(dir, func(w *workspace, account string) error {
		for id, link := range w.data.Docs {
			if link.Pulling {
				continue
			}
			local, err := w.read(link.Path)
			if err != nil || !local.exists() {
				continue
			}
			info, err := w.root.Lstat(notePath(link.Path))
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			notes = append(notes, EditorNote{editorPath(account, id), local.Title, local.Body, info.ModTime()})
		}
		return nil
	})
	if errors.Is(err, errUnavailable) || errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	sort.Slice(notes, func(i, j int) bool {
		if notes[i].Title == notes[j].Title {
			return notes[i].Path < notes[j].Path
		}
		return notes[i].Title < notes[j].Title
	})
	return notes, err
}

func (s *Service) withNote(dir, path string, visit func(*workspace, string, localNote) error) error {
	return s.withEditor(dir, func(w *workspace, account string) error {
		for id, link := range w.data.Docs {
			if link.Pulling || editorPath(account, id) != path {
				continue
			}
			local, err := w.read(link.Path)
			if err != nil || !local.exists() {
				return errUnavailable
			}
			return visit(w, link.Path, local)
		}
		return errUnavailable
	})
}

// The editor works on the body. The title header belongs to the sync format.
func (s *Service) LoadBody(dir, path string) (string, error) {
	var body string
	err := s.withNote(dir, path, func(_ *workspace, _ string, local localNote) error {
		body = local.Body
		return nil
	})
	return body, err
}

func (s *Service) SaveBody(dir, path, previous, body string) error {
	body = strings.ReplaceAll(body, "\r\n", "\n")
	// The Personal API counts UTF-16 code units in JavaScript.
	if !utf8.ValidString(body) || len(body) > noteLimit || len(utf16.Encode([]rune(body))) > 200000 {
		return errors.New("Personal の本文は20万文字以内の UTF-8 で保存してください．")
	}
	return s.withNote(dir, path, func(w *workspace, name string, local localNote) error {
		if local.Body != previous {
			return errors.New("Personal のノートが更新されました．編集内容を退避してから開き直してください．")
		}
		if body == local.Body {
			return nil
		}
		local.Body = body
		data := markdown(local.note)
		if len(data) > noteLimit {
			return errors.New("Personal のノートが大きすぎます．")
		}
		return w.fs.WriteCAS(notePath(name), &local.rawHash, data, 0600)
	})
}
