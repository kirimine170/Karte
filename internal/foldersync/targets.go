// Package foldersync mirrors explicitly selected Drive folders into a workspace.
package foldersync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"karte/internal/canonical"
)

const configDir = ".mdsys/folder-sync"

var (
	slugPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	folderPath  = regexp.MustCompile(`^/drive/(?:u/[0-9]+/)?folders/([A-Za-z0-9_-]+)/?$`)
)

type Target struct {
	Name      string     `json:"name"`
	FolderID  string     `json:"folder_id"`
	Account   string     `json:"account"`
	Enabled   bool       `json:"enabled"`
	LastSync  *time.Time `json:"last_sync,omitempty"`
	Conflicts int        `json:"conflicts"`
	// ConflictFiles lists up to a few paths so the panel can say which files differ.
	ConflictFiles []string `json:"conflict_files,omitempty"`
	Error         string   `json:"error,omitempty"`
}

type baseline struct {
	ID       string `json:"id,omitempty"`
	Hash     string `json:"hash,omitempty"`
	Conflict bool   `json:"conflict,omitempty"`
}

type state struct {
	FolderID string              `json:"folder_id"`
	Account  string              `json:"account"`
	Files    map[string]baseline `json:"files"`
}

func ParseFolder(name, input string) (string, error) {
	if !slugPattern.MatchString(name) || !filepath.IsLocal(name) {
		return "", errors.New("名前は英数字で始め、英数字と「_」「-」を64文字まで使えます")
	}
	input = strings.TrimSpace(input)
	if idPattern.MatchString(input) {
		return input, nil
	}
	if u, err := url.Parse(input); err == nil && u.Scheme == "https" && u.Host == "drive.google.com" && u.User == nil {
		if match := folderPath.FindStringSubmatch(u.EscapedPath()); match != nil {
			return match[1], nil
		}
	}
	return "", errors.New("Google DriveのフォルダのURLかIDを入力してください")
}

func List(root string) ([]Target, error) {
	targets := []Target{}
	err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		return readTargets(w, &targets)
	})
	return targets, err
}

func readTargets(w *canonical.Writer, targets *[]Target) error {
	if err := readJSON(w, path.Join(configDir, "targets.json"), targets); err != nil {
		return err
	}
	names := map[string]bool{}
	for _, target := range *targets {
		name := strings.ToLower(target.Name)
		if _, err := ParseFolder(target.Name, target.FolderID); err != nil || !idPattern.MatchString(target.FolderID) ||
			target.Account == "" || names[name] {
			return errors.New("共有フォルダの設定を読み込めません")
		}
		names[name] = true
	}
	return nil
}

func Add(ctx context.Context, root, name, input, account string, drive *Drive) error {
	id, err := ParseFolder(name, input)
	if err != nil {
		return err
	}
	if _, err := drive.folder(ctx, id); err != nil {
		return err
	}
	existing, err := List(root)
	if err != nil {
		return err
	}
	var sameAccount []Target
	for _, other := range existing {
		// Another account's folders cannot be read with this login, and are checked when that account returns.
		if other.Account == account {
			sameAccount = append(sameAccount, other)
		}
	}
	if err := CheckOverlap(ctx, drive, id, sameAccount); err != nil {
		return err
	}
	return editTargets(root, func(w *canonical.Writer, targets *[]Target) error {
		for _, target := range *targets {
			if strings.EqualFold(target.Name, name) || target.FolderID == id {
				return errors.New("この名前かフォルダはすでに登録されています")
			}
		}
		target := Target{Name: name, FolderID: id, Account: account, Enabled: true}
		s := state{}
		if err := readJSON(w, statePath(name), &s); err != nil {
			return err
		}
		entries, err := w.Entries(mirrorPath(name))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if s.FolderID == "" {
			if len(entries) != 0 {
				return errors.New("この名前の場所にファイルが残っています。別の名前を選んでください")
			}
			s = state{FolderID: id, Account: account, Files: map[string]baseline{}}
			if err := writeJSON(w, statePath(name), s); err != nil {
				return err
			}
		} else if s.FolderID != id || s.Account != account {
			return errors.New("この名前は別のGoogle Driveフォルダで使われていました。別の名前を選んでください")
		} else if errors.Is(err, os.ErrNotExist) && len(s.Files) != 0 {
			return errors.New("前に同期したローカルのフォルダが見つかりません。別の名前を選んでください")
		}
		target.Conflicts, target.ConflictFiles = countConflicts(s), conflictFiles(s)
		if err := w.MkdirAll(mirrorPath(name), 0755); err != nil {
			return err
		}
		*targets = append(*targets, target)
		return nil
	})
}

func SetEnabled(root, name, account string, enabled bool) error {
	return editTarget(root, name, func(target *Target) error {
		if enabled && target.Account != account {
			return errors.New("共有フォルダを追加したGoogleアカウントでログインしてください")
		}
		target.Enabled = enabled
		return nil
	})
}

func Remove(root, name string) error {
	return editTargets(root, func(_ *canonical.Writer, targets *[]Target) error {
		for i, target := range *targets {
			if target.Name == name {
				*targets = append((*targets)[:i], (*targets)[i+1:]...)
				return nil
			}
		}
		return errors.New("共有フォルダが見つかりません")
	})
}

func editTarget(root, name string, change func(*Target) error) error {
	return editTargets(root, func(_ *canonical.Writer, targets *[]Target) error {
		for i := range *targets {
			if (*targets)[i].Name == name {
				return change(&(*targets)[i])
			}
		}
		return errors.New("共有フォルダが見つかりません")
	})
}

func editTargets(root string, change func(*canonical.Writer, *[]Target) error) error {
	return canonical.WithWriter(root, func(w *canonical.Writer) error {
		targets := []Target{}
		if err := readTargets(w, &targets); err != nil {
			return err
		}
		if err := change(w, &targets); err != nil {
			return err
		}
		return writeJSON(w, path.Join(configDir, "targets.json"), targets)
	})
}

func statePath(name string) string  { return path.Join(configDir, "state-"+name+".json") }
func mirrorPath(name string) string { return path.Join("content", "shared", name) }

func readJSON(w *canonical.Writer, name string, value any) error {
	raw, err := w.Read(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, value); err != nil {
		return fmt.Errorf("共有フォルダの設定を読み込めません: %w", err)
	}
	return nil
}

func writeJSON(w *canonical.Writer, name string, value any) error {
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return w.Write(name, raw, 0600)
}

func conflictFiles(s state) []string {
	var names []string
	for name, file := range s.Files {
		if file.Conflict {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	if len(names) > 5 {
		names = names[:5]
	}
	return names
}

func countConflicts(s state) int {
	count := 0
	for _, file := range s.Files {
		if file.Conflict {
			count++
		}
	}
	return count
}

// CheckOverlap refuses a folder that contains, or sits inside, another target.
// Two targets over the same Drive files would mirror them twice and report false conflicts.
func CheckOverlap(ctx context.Context, d *Drive, id string, others []Target) error {
	if len(others) == 0 {
		return nil
	}
	mine, err := d.lineage(ctx, id)
	if err != nil {
		return err
	}
	for _, other := range others {
		if other.FolderID == id {
			return &OverlapError{fmt.Sprintf("「%s」と同じフォルダです。別のフォルダを選んでください", other.Name)}
		}
		theirs, err := d.lineage(ctx, other.FolderID)
		if err != nil {
			return err
		}
		if slices.Contains(mine, other.FolderID) || slices.Contains(theirs, id) {
			return &OverlapError{fmt.Sprintf("「%s」と重なるフォルダです（片方がもう片方の中にあります）。重ならないフォルダを選ぶか、先に「%s」を一覧から外してください", other.Name, other.Name)}
		}
	}
	return nil
}

// SetError records a message on a target without changing anything else.
func SetError(root, name, message string) error {
	return editTarget(root, name, func(target *Target) error {
		target.Error = message
		return nil
	})
}

// OverlapError means the folder shares Drive files with another target.
type OverlapError struct{ Message string }

func (e *OverlapError) Error() string { return e.Message }
