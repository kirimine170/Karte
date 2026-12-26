package personalsync

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"karte/internal/canonical"

	"github.com/google/uuid"
)

const noteLimit = 2 << 20
const stateFile = "state.json"

var errLocalChanged = errors.New("同期中にローカルのファイルが変わりました．")

type entry struct {
	Path      string `json:"path"`
	Hash      string `json:"hash"`
	UpdatedAt string `json:"updated_at,omitempty"`
	Pulling   bool   `json:"pulling,omitempty"`
}

type pendingMove struct {
	Path   string `json:"path"`
	Backup string `json:"backup"`
}

type state struct {
	Docs    map[string]entry `json:"docs"`
	Last    *Result          `json:"last,omitempty"`
	Pending *pendingMove     `json:"pending,omitempty"`
}

type workspace struct {
	root  *os.Root
	fs    *canonical.Writer
	data  state
	notes os.FileInfo
}

func accountPath(conn connection) string {
	hash := canonical.Hash([]byte(conn.Base + "\n" + conn.Handle))
	return filepath.Join("karte-personal", conn.Handle+"-"+hash[:16])
}

func openAccount(dir string, conn connection, create bool) (*os.Root, error) {
	if dir == "" {
		return nil, errors.New("ワークスペースを開いてください．")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	relative := accountPath(conn)
	for _, part := range []string{filepath.Dir(relative), relative} {
		if create {
			if err = root.Mkdir(part, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return nil, err
			}
		}
		info, err := root.Lstat(part)
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			return nil, errors.New("Personal のフォルダの場所を確認してください．")
		}
	}
	return root.OpenRoot(relative)
}

func validName(name string) bool {
	return filepath.IsLocal(name) && name == filepath.Base(name) && strings.EqualFold(filepath.Ext(name), ".md") &&
		!strings.ContainsAny(name, `\/:*?"<>|`) && !strings.ContainsFunc(name, unicode.IsControl)
}

func loadState(fs *canonical.Writer) (state, error) {
	data := state{Docs: make(map[string]entry)}
	raw, err := fs.Read(stateFile)
	if errors.Is(err, os.ErrNotExist) {
		return data, nil
	}
	if err != nil {
		return data, err
	}
	invalid := errors.New("Personal の同期状態を読み取れませんでした．")
	if json.Unmarshal(raw, &data) != nil || data.Docs == nil {
		return state{}, invalid
	}
	paths := make(map[string]bool)
	for id, doc := range data.Docs {
		path := strings.ToLower(doc.Path)
		if id == "" || id == "." || id == ".." || !validName(doc.Path) || paths[path] || len(doc.Hash) != 64 ||
			(doc.UpdatedAt != "" && !validVersion(doc.UpdatedAt)) {
			return state{}, invalid
		}
		paths[path] = true
	}
	if p := data.Pending; p != nil && (!validName(p.Path) || !validName(p.Backup)) {
		return state{}, invalid
	}
	return data, nil
}

func (w *workspace) save() error {
	raw, err := json.MarshalIndent(w.data, "", "  ")
	if err != nil {
		return err
	}
	return w.fs.Write(stateFile, raw, 0600)
}

func (w *workspace) recoverMove() error {
	p := w.data.Pending
	if p == nil {
		return nil
	}
	path, backup := notePath(p.Path), filepath.Join("recovery", p.Backup)
	if _, err := w.fs.Permissions(backup); err == nil {
		// A newly created file at the original path already holds the latest edit.
		if err := w.root.Link(backup, path); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		if err := w.syncMove(); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	w.data.Pending = nil
	return w.save()
}

func (w *workspace) files() (map[string]string, error) {
	items, err := w.fs.Entries("notes")
	if errors.Is(err, os.ErrNotExist) {
		if len(w.data.Docs) > 0 {
			return nil, errors.New("Personal のノートフォルダがありません．元の場所に戻してください．")
		}
		err = w.fs.MkdirAll("notes", 0700)
	}
	if err != nil {
		return nil, err
	}
	w.notes, err = w.root.Lstat("notes")
	if err != nil || !w.notes.IsDir() {
		return nil, errLocalChanged
	}
	files := make(map[string]string)
	for _, item := range items {
		if item.IsDir() || !strings.EqualFold(filepath.Ext(item.Name()), ".md") {
			continue
		}
		name := item.Name()
		folded := strings.ToLower(name)
		if !item.Type().IsRegular() || !validName(name) || files[folded] != "" {
			return nil, fmt.Errorf("「%s」のファイル名か種類を確認してください．", name)
		}
		files[folded] = name
	}
	return files, nil
}

func notePath(name string) string { return filepath.Join("notes", name) }

type localNote struct {
	note
	rawHash string
}

func (l localNote) exists() bool { return l.rawHash != "" }

func (n note) hash() string {
	raw, _ := json.Marshal(n)
	return canonical.Hash(raw)
}

func markdown(n note) []byte {
	title, _ := json.Marshal(n.Title)
	return []byte("---\ntitle: " + string(title) + "\n---\n" + n.Body)
}

func (w *workspace) read(name string) (localNote, error) {
	raw, err := w.fs.ReadLimit(notePath(name), noteLimit)
	if errors.Is(err, os.ErrNotExist) {
		return localNote{}, nil
	}
	if err != nil {
		return localNote{}, err
	}
	if !utf8.Valid(raw) {
		return localNote{}, errors.New("UTF-8 の Markdown ファイルを使ってください．")
	}
	content := strings.ReplaceAll(string(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))), "\r\n", "\n")
	n := note{Title: strings.TrimSuffix(name, filepath.Ext(name)), Body: content}
	if front, ok := strings.CutPrefix(content, "---\ntitle: "); ok {
		if title, body, found := strings.Cut(front, "\n---\n"); found && !strings.Contains(title, "\n") {
			// JSON の文字列は YAML の二重引用符つき文字列として読める．
			n.Title, n.Body = title, body
			if strings.HasPrefix(strings.TrimSpace(title), "\"") && json.Unmarshal([]byte(title), &n.Title) != nil {
				return localNote{}, errors.New("ノートの title の引用符を確認してください．")
			}
		}
	}
	return localNote{note: n.normalized(), rawHash: canonical.Hash(raw)}, nil
}

func (w *workspace) check(name, expected string) error {
	info, err := w.root.Lstat("notes")
	if err != nil || !os.SameFile(info, w.notes) {
		return errLocalChanged
	}
	raw, err := w.fs.ReadLimit(notePath(name), noteLimit)
	if errors.Is(err, os.ErrNotExist) && expected == "" {
		return nil
	}
	if err == nil && canonical.Hash(raw) == expected {
		return nil
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return errLocalChanged
}

// replace moves the old file to recovery before checking it, then installs the
// new file without replacing anything an editor created in the meantime.
func (w *workspace) replace(name, expected string, data []byte) error {
	path := notePath(name)
	if err := w.check(name, expected); err != nil {
		return err
	}
	if data != nil {
		temp, err := w.stage(data)
		if err != nil {
			return err
		}
		defer w.fs.Remove(temp)
		if expected != "" {
			if err := w.backup(name, expected); err != nil {
				return err
			}
		}
		if err := w.root.Link(temp, path); err != nil {
			return err
		}
		return w.fs.SyncDir("notes")
	}
	return w.backup(name, expected)
}

func (w *workspace) stage(data []byte) (string, error) {
	temp := filepath.Join(".mdsys", uuid.NewString())
	return temp, w.fs.WriteCAS(temp, nil, data, 0600)
}

func (w *workspace) backup(name, expected string) error {
	if err := w.fs.MkdirAll("recovery", 0700); err != nil {
		return err
	}
	backup := uuid.NewString() + ".md"
	w.data.Pending = &pendingMove{Path: name, Backup: backup}
	if err := w.save(); err != nil {
		return err
	}
	path := filepath.Join("recovery", backup)
	if err := w.root.Rename(notePath(name), path); err != nil {
		return err
	}
	if err := w.syncMove(); err != nil {
		return err
	}
	raw, err := w.fs.ReadLimit(path, noteLimit)
	if err != nil || canonical.Hash(raw) != expected {
		// Leave the move in state so recovery can restore it without overwriting.
		return errLocalChanged
	}
	return nil
}

func (w *workspace) syncMove() error {
	// Persist the backup before flushing the removal from notes.
	if err := w.fs.SyncDir("recovery"); err != nil {
		return err
	}
	return w.fs.SyncDir("notes")
}

func (w *workspace) conflict(doc document) (string, error) {
	name := canonical.Hash([]byte(doc.ID + "\n" + doc.UpdatedAt))[:16] + ".md"
	path := filepath.Join("conflicts", name)
	if err := w.fs.MkdirAll("conflicts", 0700); err != nil {
		return "", err
	}
	temp, err := w.stage(markdown(doc.note))
	if err != nil {
		return "", err
	}
	defer w.fs.Remove(temp)
	err = w.root.Link(temp, path)
	if errors.Is(err, os.ErrExist) {
		// Keep an existing copy for this version, including user edits.
		_, err = w.fs.Permissions(path)
	}
	if err != nil {
		return "", err
	}
	return filepath.ToSlash(path), w.fs.SyncDir("conflicts")
}

func pulledName(doc document, files map[string]string) string {
	title := []rune(doc.Title)
	if len(title) > 32 {
		title = title[:32]
	}
	clean := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`\/:*?"<>|`, r) {
			return '_'
		}
		return r
	}, string(title))
	clean = strings.Trim(clean, ". ")
	if clean == "" {
		clean = "note"
	}
	stem := clean + " " + canonical.Hash([]byte(doc.ID))[:12]
	name := stem + ".md"
	for i := 2; files[strings.ToLower(name)] != ""; i++ {
		name = fmt.Sprintf("%s %d.md", stem, i)
	}
	return name
}
