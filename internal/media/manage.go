package media

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"unicode"

	"karte/internal/canonical"
)

// Imports, saves and moves share the same lock so their destination checks agree.
var fileMu sync.Mutex

func validName(name string) bool {
	return name != "" && name != "." && name != ".." && strings.TrimSpace(name) == name &&
		!strings.HasSuffix(name, ".") && !strings.ContainsAny(name, `/\:<>"|?*`) &&
		strings.IndexFunc(name, unicode.IsControl) == -1 && filepath.IsLocal(name)
}

func csvName(name string) (string, error) {
	// A bare filename refers to the shared directory. Nested paths must
	// use the full managed prefix, as returned by the gallery.
	relative, managed := strings.CutPrefix(name, "data/csv/")
	for _, part := range strings.Split(relative, "/") {
		if !validName(part) {
			return "", fmt.Errorf("invalid CSV path: %q", name)
		}
	}
	if (!managed && strings.Contains(name, "/")) || len(path.Base(relative)) <= 4 || !strings.EqualFold(path.Ext(relative), ".csv") {
		return "", fmt.Errorf("invalid CSV path: %q", name)
	}
	return "data/csv/" + relative, nil
}

func (s Service) imageName(name string) (string, error) {
	if !strings.Contains(name, "/") {
		name = "data/image/" + name
	}
	ext := strings.ToLower(path.Ext(name))
	allowed := strings.HasPrefix(name, "data/image/") && ext == ".webp"
	if allowed {
		for _, part := range strings.Split(name, "/") {
			if !validName(part) {
				allowed = false
				break
			}
		}
	}
	if !allowed || len(path.Base(name)) <= len(ext) || s.isDecisionPath(filepath.Join(s.DataDir, name)) {
		return "", fmt.Errorf("invalid image path: %q", name)
	}
	return name, nil
}

// fileInfo rejects symlinks and special files, including symlinked directories.
func fileInfo(root *os.Root, name string) (fs.FileInfo, error) {
	for dir := path.Dir(name); dir != "."; dir = path.Dir(dir) {
		info, err := root.Lstat(dir)
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("invalid directory: %s", dir)
		}
	}
	info, err := root.Lstat(name)
	if err == nil && !info.Mode().IsRegular() {
		return nil, fmt.Errorf("not a regular file: %s", name)
	}
	return info, err
}

func prepareMediaDir(root *os.Root, dir string) error {
	for _, name := range []string{"data", dir} {
		if err := root.Mkdir(name, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
		info, err := root.Lstat(name)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("invalid media directory: %s", name)
		}
	}
	return nil
}

func (s Service) RenameCsvFile(oldPath, name string) (string, error) {
	oldPath, err := csvName(oldPath)
	if err != nil {
		return "", err
	}
	return s.renameMedia(oldPath, name, false)
}

func (s Service) RenameImageFile(oldPath, name string) (string, error) {
	oldPath, err := s.imageName(oldPath)
	if err != nil {
		return "", err
	}
	return s.renameMedia(oldPath, name, true)
}

func (s Service) DeleteCsvFile(name string) error {
	name, err := csvName(name)
	if err != nil {
		return err
	}
	return s.trashMedia(name, false)
}

func (s Service) DeleteImageFile(name string) error {
	name, err := s.imageName(name)
	if err != nil {
		return err
	}
	return s.trashMedia(name, true)
}

func (s Service) renameMedia(oldPath, name string, image bool) (string, error) {
	ext := path.Ext(oldPath)
	if !validName(name) || len(name) <= len(ext) || !strings.EqualFold(path.Ext(name), ext) {
		return "", fmt.Errorf("invalid file name: %q", name)
	}
	if !image && strings.Contains(name, ")") {
		return "", fmt.Errorf("CSV filenames with a closing parenthesis cannot be used in imports")
	}
	newPath := path.Join(path.Dir(oldPath), name)
	if image {
		if _, err := s.imageName(newPath); err != nil {
			return "", err
		}
	}

	fileMu.Lock()
	defer fileMu.Unlock()
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	moves, err := mediaMoves(root, oldPath, newPath, image)
	if err != nil {
		return "", err
	}
	if oldPath == newPath {
		return newPath, nil
	}
	targets := []string{newPath}
	if image {
		targets = append(targets, imageCompanions(newPath)...)
		targets = append(targets, sourceMarker(newPath))
	}
	sources := make(map[string]string, len(moves))
	for _, move := range moves {
		sources[move.to] = move.from
	}
	for _, target := range targets {
		if err := checkMoveTarget(root, fileMove{sources[target], target}); err != nil {
			return "", err
		}
	}
	var changed []string
	err = canonical.WithWriter(s.DataDir, func(writer *canonical.Writer) error {
		notes, err := s.findNoteEdits(root, writer, moves)
		if err != nil {
			return err
		}
		if err := moveFiles(root, moves); err != nil {
			return err
		}
		for i, note := range notes {
			if err := note.write(writer, note.before, note.after); err != nil {
				// A write can fail while syncing after the replacement.
				if current, readErr := writer.CurrentHash(note.name); readErr == nil &&
					current != nil && *current == canonical.Hash(note.after) {
					err = errors.Join(err, note.write(writer, note.after, note.before))
				}
				for j := i - 1; j >= 0; j-- {
					err = errors.Join(err, notes[j].write(writer, notes[j].after, notes[j].before))
				}
				return errors.Join(err, undoMoves(root, moves))
			}
			changed = append(changed, note.name)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if len(changed) > 0 {
		s.emit("media-notes-changed", map[string]interface{}{"paths": changed})
	}
	return newPath, nil
}

type fileMove struct{ from, to string }

func mediaMoves(root *os.Root, from, to string, image bool) ([]fileMove, error) {
	if _, err := fileInfo(root, from); err != nil {
		return nil, err
	}
	moves := []fileMove{{from, to}}
	if !image {
		return moves, nil
	}

	fromBase := strings.TrimSuffix(from, path.Ext(from))
	toBase := strings.TrimSuffix(to, path.Ext(to))
	companions := imageCompanions(from)
	if source, marked := webpSource(root, from); source != "" {
		companions = append(companions, source)
		if marked {
			companions = append(companions, sourceMarker(from))
		}
	}
	for _, companion := range companions {
		if _, err := fileInfo(root, companion); errors.Is(err, fs.ErrNotExist) {
			continue
		} else if err != nil {
			return nil, err
		}
		moves = append(moves, fileMove{companion, toBase + strings.TrimPrefix(companion, fromBase)})
	}
	return moves, nil
}

func imageCompanions(name string) []string {
	ext := path.Ext(name)
	base := strings.TrimSuffix(name, ext)
	suffixes := append([]string{".yaml"}, backupImageExtCandidates...)
	var companions []string
	for _, suffix := range suffixes {
		if !strings.EqualFold(ext, suffix) {
			companions = append(companions, base+suffix)
		}
	}
	return companions
}

func (s Service) trashMedia(name string, image bool) error {
	fileMu.Lock()
	defer fileMu.Unlock()
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := root.Mkdir(".trash", 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	info, err := root.Lstat(".trash")
	if err != nil || !info.IsDir() {
		return fmt.Errorf("invalid trash directory")
	}
	// Each deletion has its own directory, keeping companions together.
	for index := 0; ; index++ {
		dir := path.Join(".trash", fmt.Sprintf("%d", index))
		if err := root.Mkdir(dir, 0o755); errors.Is(err, fs.ErrExist) {
			continue
		} else if err != nil {
			return err
		}
		moves, err := mediaMoves(root, name, path.Join(dir, path.Base(name)), image)
		if err == nil {
			err = moveFiles(root, moves)
		}
		if err != nil {
			return errors.Join(err, root.Remove(dir))
		}
		return nil
	}
}

func moveFiles(root *os.Root, moves []fileMove) error {
	for i, move := range moves {
		if err := moveFile(root, move); err != nil {
			return errors.Join(err, undoMoves(root, moves[:i]))
		}
	}
	return nil
}

func undoMoves(root *os.Root, moves []fileMove) (err error) {
	for i := len(moves) - 1; i >= 0; i-- {
		err = errors.Join(err, moveFile(root, fileMove{moves[i].to, moves[i].from}))
	}
	return err
}

func checkMoveTarget(root *os.Root, move fileMove) error {
	target, err := root.Lstat(move.to)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if move.from != "" && strings.EqualFold(move.from, move.to) {
		source, err := root.Lstat(move.from)
		if err != nil {
			return err
		}
		if os.SameFile(source, target) {
			return nil
		}
	}
	return fmt.Errorf("target already exists: %s", move.to)
}

func moveFile(root *os.Root, move fileMove) error {
	if move.from == move.to {
		return nil
	}
	if err := checkMoveTarget(root, move); err != nil {
		return err
	}
	if !strings.EqualFold(move.from, move.to) {
		return root.Rename(move.from, move.to)
	}

	dir := path.Join(path.Dir(move.from), ".karte-"+rand.Text())
	if err := root.Mkdir(dir, 0o700); err != nil {
		return err
	}
	defer root.Remove(dir)
	temp := path.Join(dir, "media")
	if err := root.Rename(move.from, temp); err != nil {
		return err
	}
	// A separate directory entry may still occupy the target.
	err := checkMoveTarget(root, fileMove{to: move.to})
	if err == nil {
		err = root.Rename(temp, move.to)
	}
	if err != nil {
		return errors.Join(err, root.Rename(temp, move.from))
	}
	return nil
}
