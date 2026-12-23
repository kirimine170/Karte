package media

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func putMedia(t *testing.T, s Service, name, data string) {
	t.Helper()
	full := filepath.Join(s.DataDir, name)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

func checkMedia(t *testing.T, s Service, name, want string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(s.DataDir, name))
	if err != nil || string(data) != want {
		t.Fatalf("%s = %q, %v; want %q", name, data, err, want)
	}
}

func checkMissing(t *testing.T, s Service, name string) {
	t.Helper()
	if _, err := os.Lstat(filepath.Join(s.DataDir, name)); !os.IsNotExist(err) {
		t.Fatalf("%s: expected missing file, got %v", name, err)
	}
}

func TestCsvPaths(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	putMedia(t, s, "content/outside.csv", "original\n")
	putMedia(t, s, "data/csv/inside.CSV", "old\n")
	for _, name := range []string{
		"", ".csv", "folder/file.csv", "../outside.csv", "data/csv/../outside.csv",
		"data/csv/nested/../../outside.csv", "data/csv/./inside.CSV", "data/csv//inside.CSV",
		"data/csv/inside.tsv", "content/outside.csv", "/data/csv/inside.CSV",
		`C:\data\inside.csv`, `data/csv/nested\inside.csv`, "inside.csv ", "no\x00.csv",
	} {
		t.Run(name, func(t *testing.T) {
			switch name {
			case "content/outside.csv", "data/csv/./inside.CSV", "data/csv//inside.CSV":
				if _, err := s.GetCsvFile(name); err != nil {
					t.Errorf("GetCsvFile(%q): %v", name, err)
				}
			default:
				if _, err := s.GetCsvFile(name); err == nil {
					t.Errorf("GetCsvFile accepted %q", name)
				}
			}
			if err := s.SaveCsvFile(name, [][]string{{"bad"}}); err == nil {
				t.Errorf("SaveCsvFile accepted %q", name)
			}
		})
	}
	checkMedia(t, s, "content/outside.csv", "original\n")
	checkMedia(t, s, "data/csv/inside.CSV", "old\n")
	records := [][]string{{"a", "b"}, {"comma,value", "newline\nvalue"}}
	if err := s.SaveCsvFile("new.csv", records); err != nil {
		t.Fatal(err)
	}
	putMedia(t, s, "data/csv/nested/sample.csv", "a,b\n")
	if err := s.SaveCsvFile("data/csv/nested/sample.csv", records); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"new.csv", "data/csv/nested/sample.csv"} {
		got, err := s.GetCsvFile(name)
		if err != nil || !reflect.DeepEqual(got, records) {
			t.Fatalf("GetCsvFile(%q) = %v, %v", name, got, err)
		}
	}
}

func TestCsvRejectsSymlinks(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	putMedia(t, s, "content/outside.csv", "original\n")
	putMedia(t, s, "data/csv/inside.csv", "inside\n")
	outside := t.TempDir()
	putMedia(t, Service{DataDir: outside}, "outside.csv", "outside\n")
	if err := os.Symlink(filepath.Join(outside, "outside.csv"), filepath.Join(s.DataDir, "data/csv/link.csv")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(s.DataDir, "data/csv/link")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"link.csv", "data/csv/link/outside.csv"} {
		if _, err := s.GetCsvFile(name); err == nil {
			t.Fatalf("read symlink: %s", name)
		}
		if err := s.SaveCsvFile(name, [][]string{{"replace"}}); err == nil {
			t.Fatalf("wrote through symlink: %s", name)
		}
	}
	checkMedia(t, s, "content/outside.csv", "original\n")
}

func TestManageImage(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	files := map[string]string{".webp": "image", ".yaml": "caption: Test\n", ".png": "original", "_source.webp": "alternate", ".webp.source": sourceHash([]byte("alternate"))}
	for suffix, data := range files {
		putMedia(t, s, "data/image/photo"+suffix, data)
	}
	note := strings.Join([]string{
		`![photo](data/image/photo.webp "Title")`,
		`![photo](../../data/image/photo.webp?x=1#fragment)`,
		`<img src="/image/data/image/photo.webp">`,
		`[backup]: <data/image/photo.png>`,
		`![other](data/image/not-photo.webp) ![other](data/image/photo.webp.old)`,
		`![remote](https://example.com/data/image/photo.webp)`,
		"`![example](data/image/photo.webp)`",
		"```md",
		`![example](data/image/photo.webp)`,
		"```",
	}, "\r\n")
	const notePath = "content/sub/note.md"
	putMedia(t, s, notePath, note)
	putMedia(t, s, "data/image/new photo.yaml", "occupied")
	if _, err := s.RenameImageFile("data/image/photo.webp", "new photo.webp"); err == nil {
		t.Fatal("rename accepted an occupied sidecar")
	}
	checkMedia(t, s, "data/image/photo.webp", "image")
	checkMedia(t, s, notePath, note)
	if err := os.Remove(filepath.Join(s.DataDir, "data/image/new photo.yaml")); err != nil {
		t.Fatal(err)
	}
	path, err := s.RenameImageFile("data/image/photo.webp", "new photo.webp")
	if err != nil || path != "data/image/new photo.webp" {
		t.Fatalf("rename = %q, %v", path, err)
	}
	for suffix, data := range files {
		checkMedia(t, s, "data/image/new photo"+suffix, data)
		checkMissing(t, s, "data/image/photo"+suffix)
	}
	list := s.GetImageList()
	if len(list) != 1 || list[0].Path != path || list[0].OriginalPath != "data/image/new photo.png" {
		t.Fatalf("unexpected gallery list: %+v", list)
	}
	lines := strings.Split(note, "\r\n")
	for i := 0; i < 4; i++ {
		lines[i] = strings.Replace(lines[i], "/photo.", "/new%20photo.", 1)
	}
	checkMedia(t, s, notePath, strings.Join(lines, "\r\n"))
	if err := s.DeleteImageFile(path); err != nil {
		t.Fatal(err)
	}
	for suffix, data := range files {
		checkMedia(t, s, ".trash/0/new photo"+suffix, data)
		checkMissing(t, s, "data/image/new photo"+suffix)
	}
}

func TestManageCsv(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	putMedia(t, s, "data/csv/table.csv", "value\n")
	putMedia(t, s, "data/csv/other.csv", "occupied\n")
	note := strings.Join([]string{
		`@import(type="csv" path="data/csv/table.csv" select="value")`,
		`@import(type=csv, src='./data/csv/table.csv')`,
		`@import table.csv`,
		`[table](data/csv/table.csv)`,
		`@import(type="csv" path="data/csv/not-table.csv")`,
		`@import(type="csv" path="data/csv/nested/table.csv")`,
		`@import(type="md" path="data/csv/table.csv")`,
		`Text about data/csv/table.csv`,
	}, "\n")
	putMedia(t, s, "content/note.md", note)
	for _, name := range []string{"other.csv", "../moved.csv", "nested/moved.csv", "new.tsv"} {
		if _, err := s.RenameCsvFile("data/csv/table.csv", name); err == nil {
			t.Fatalf("accepted invalid or occupied name %s", name)
		}
	}
	checkMedia(t, s, "data/csv/other.csv", "occupied\n")
	checkMedia(t, s, "content/note.md", note)
	const target = "data/csv/new table.csv"
	if path, err := s.RenameCsvFile("data/csv/table.csv", "new table.csv"); err != nil || path != target {
		t.Fatalf("rename = %q, %v", path, err)
	}
	lines := strings.Split(note, "\n")
	lines[0] = strings.Replace(lines[0], "table.csv", "new table.csv", 1)
	lines[1] = strings.Replace(lines[1], "table.csv", "new table.csv", 1)
	lines[2] = `@import(type="csv", path="data/csv/new table.csv")`
	lines[3] = strings.Replace(lines[3], "table.csv", "new%20table.csv", 1)
	checkMedia(t, s, "content/note.md", strings.Join(lines, "\n"))
	checkMissing(t, s, "data/csv/table.csv")
	checkMedia(t, s, target, "value\n")

	if err := s.DeleteCsvFile(target); err != nil {
		t.Fatal(err)
	}
	putMedia(t, s, target, "different\n")
	if err := s.DeleteCsvFile(target); err != nil {
		t.Fatal(err)
	}
	checkMissing(t, s, target)
	checkMedia(t, s, ".trash/0/new table.csv", "value\n")
	checkMedia(t, s, ".trash/1/new table.csv", "different\n")
}

func TestImportRejectsLinkedDirectory(t *testing.T) {
	var pngData bytes.Buffer
	if err := png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"data", "data/csv", "data/image"} {
		t.Run(dir, func(t *testing.T) {
			s := Service{DataDir: t.TempDir()}
			outside := t.TempDir()
			if err := os.MkdirAll(filepath.Join(s.DataDir, path.Dir(dir)), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, filepath.Join(s.DataDir, dir)); err != nil {
				t.Skipf("symlinks unavailable: %v", err)
			}
			tests := []struct {
				name   string
				data   []byte
				file   func(string) (string, error)
				base64 func(string, string) (string, error)
			}{
				{"table.csv", []byte("heading\n"), s.ImportCsvFile, s.ImportCsvBase64},
				{"photo.png", pngData.Bytes(), s.ImportImageFile, s.ImportImageBase64},
			}
			for _, test := range tests {
				if dir != "data" && (dir == "data/csv") != (path.Ext(test.name) == ".csv") {
					continue
				}
				src := filepath.Join(t.TempDir(), test.name)
				if err := os.WriteFile(src, test.data, 0o644); err != nil {
					t.Fatal(err)
				}
				if _, err := test.file(src); err == nil {
					t.Errorf("imported %s through linked %s", test.name, dir)
				}
				if _, err := test.base64(test.name, base64.StdEncoding.EncodeToString(test.data)); err == nil {
					t.Errorf("imported base64 %s through linked %s", test.name, dir)
				}
			}
			if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
				t.Fatalf("outside directory: %v, %v", entries, err)
			}
		})
	}
}

func TestCsvReadLegacyPaths(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	for _, dir := range []string{".", "data", "data/csv"} {
		putMedia(t, s, path.Join(dir, "metrics.csv"), dir+"\n")
	}
	for name, want := range map[string]string{
		"metrics.csv": ".", "./metrics.csv": ".", "data/metrics.csv": "data",
		"./data/csv/metrics.csv": "data/csv",
	} {
		got, err := s.GetCsvFile(name)
		if err != nil || !reflect.DeepEqual(got, [][]string{{want}}) {
			t.Fatalf("GetCsvFile(%q) = %v, %v; want %q", name, got, err, want)
		}
	}
	note := "@import metrics.csv\n@import ./data/csv/metrics.csv"
	putMedia(t, s, "content/note.md", note)
	if _, err := s.RenameCsvFile("data/csv/metrics.csv", "updated.csv"); err != nil {
		t.Fatal(err)
	}
	checkMedia(t, s, "content/note.md", "@import metrics.csv\n@import ./data/csv/updated.csv")
	for _, name := range []string{"data/metrics.csv", "./metrics.csv"} {
		if err := s.SaveCsvFile(name, [][]string{{"changed"}}); err == nil {
			t.Fatalf("saved unmanaged path %s", name)
		}
		if _, err := s.RenameCsvFile(name, "updated.csv"); err == nil {
			t.Fatalf("renamed unmanaged path %s", name)
		}
		if err := s.DeleteCsvFile(name); err == nil {
			t.Fatalf("deleted unmanaged path %s", name)
		}
	}
}

func TestCsvImportKeepsSearchableName(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	name, err := s.ImportCsvBase64("売上 表.csv", "aGVhZGluZwo=")
	if err != nil || name != "data/csv/売上 表.csv" {
		t.Fatalf("import = %q, %v", name, err)
	}
	checkMedia(t, s, name, "heading\n")
}

func TestMoveRollsBackAfterCollision(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	putMedia(t, s, "first", "one")
	putMedia(t, s, "second", "two")
	putMedia(t, s, "occupied", "keep")
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := moveFiles(root, []fileMove{{"first", "new"}, {"second", "occupied"}}); err == nil {
		t.Fatal("move accepted a collision")
	}
	checkMedia(t, s, "first", "one")
	checkMedia(t, s, "second", "two")
	checkMedia(t, s, "occupied", "keep")
	checkMissing(t, s, "new")
}

func TestRenameMediaCase(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	files := map[string]string{
		".webp": "image", ".yaml": "caption: Test\n", ".png": "original",
		"_source.webp": "alternate", ".webp.source": sourceHash([]byte("alternate")),
	}
	for suffix, data := range files {
		putMedia(t, s, "data/image/Photo"+suffix, data)
	}
	putMedia(t, s, "data/csv/Table.csv", "value\n")
	putMedia(t, s, "content/note.md", "![photo](data/image/Photo.webp)\n\n@import Table.csv")
	if _, err := s.RenameImageFile("Photo.webp", "photo.webp"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RenameCsvFile("Table.csv", "table.csv"); err != nil {
		t.Fatal(err)
	}
	for suffix, data := range files {
		checkMedia(t, s, "data/image/photo"+suffix, data)
	}
	checkMedia(t, s, "data/csv/table.csv", "value\n")
	checkMedia(t, s, "content/note.md", "![photo](data/image/photo.webp)\n\n@import data/csv/table.csv")
	for _, dir := range []string{"image", "csv"} {
		entries, err := os.ReadDir(filepath.Join(s.DataDir, "data", dir))
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if name := entry.Name(); name != strings.ToLower(name) || strings.HasPrefix(name, ".karte-") {
				t.Errorf("unexpected name in %s: %s", dir, name)
			}
		}
	}
}

func TestRenameCaseRejectsSeparateEntry(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	const from = "data/image/Photo.webp"
	const to = "data/image/photo.webp"
	putMedia(t, s, from, "image")
	old := filepath.Join(s.DataDir, from)
	next := filepath.Join(s.DataDir, to)
	if err := os.Link(old, next); err != nil {
		t.Skipf("cannot create a separate link: %v", err)
	}
	if _, err := s.RenameImageFile(from, "photo.webp"); err == nil {
		t.Fatal("renamed over a separate directory entry")
	}
	checkMedia(t, s, from, "image")
	checkMedia(t, s, to, "image")
}
