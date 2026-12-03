package main

import (
	"context"
	"crypto/sha256"
	"debug/buildinfo"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestMergeEnvOverridesWindowsPathCaseInsensitively(t *testing.T) {
	merged := mergeEnv([]string{"Path=original", "OTHER=preserved"}, map[string]string{"PATH": "runtime-dlls;compiler"})
	var paths []string
	for _, item := range merged {
		name, value, _ := strings.Cut(item, "=")
		if strings.EqualFold(name, "PATH") {
			paths = append(paths, value)
		}
	}
	if runtime.GOOS == "windows" {
		if len(paths) != 1 || paths[0] != "runtime-dlls;compiler" {
			t.Fatalf("Windows PATH override lost or duplicated: %v", merged)
		}
	} else if len(paths) != 2 {
		t.Fatalf("case-sensitive environment keys were merged: %v", merged)
	}
}

func TestBuildKarteMCPBinaryUsesTargetPlatform(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	artifact := t.TempDir()
	target := target{Platform: "windows/amd64", ArtifactDir: artifact}
	if err := buildKarteMCPBinary(context.Background(), root, target); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(artifact, "karte-mcp.exe")
	info, err := buildinfo.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	settings := map[string]string{}
	for _, setting := range info.Settings {
		settings[setting.Key] = setting.Value
	}
	if settings["GOOS"] != "windows" || settings["GOARCH"] != "amd64" {
		t.Fatalf("wrong target in MCP artifact: GOOS=%q GOARCH=%q", settings["GOOS"], settings["GOARCH"])
	}
}

func TestSignAndVerifyAppBundleSealsFinalArtifact(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake codesign executable uses a POSIX script")
	}
	root := t.TempDir()
	artifactDir := filepath.Join(root, "dist")
	if err := os.MkdirAll(filepath.Join(artifactDir, "Karte.app"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(artifactDir, "karte-mcp"), []byte("synthetic executable"), 0o755); err != nil {
		t.Fatal(err)
	}
	binDir := filepath.Join(root, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(root, "codesign.log")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CODESIGN_LOG\"\n"
	if err := os.WriteFile(filepath.Join(binDir, "codesign"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("CODESIGN_LOG", logPath)
	t.Setenv("MACOS_CODESIGN_IDENTITY", "Developer ID Test")

	if err := signAndVerifyAppBundle(context.Background(), artifactDir); err != nil {
		t.Fatal(err)
	}
	if err := signAndVerifyMCPBinary(context.Background(), artifactDir); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 4 || !strings.Contains(lines[0], "--force --deep --sign Developer ID Test --timestamp=none") ||
		!strings.Contains(lines[1], "--verify --deep --strict --verbose=2") ||
		!strings.Contains(lines[2], "--force --sign Developer ID Test --timestamp=none "+filepath.Join(artifactDir, "karte-mcp")) ||
		!strings.Contains(lines[3], "--verify --strict --verbose=2 "+filepath.Join(artifactDir, "karte-mcp")) {
		t.Fatalf("unexpected codesign calls: %q", lines)
	}
}

func TestSignAndVerifyAppBundleRequiresBundle(t *testing.T) {
	if err := signAndVerifyAppBundle(context.Background(), t.TempDir()); err == nil {
		t.Fatal("missing app bundle was accepted")
	}
}

func TestSignAndVerifyMCPBinaryRequiresExecutable(t *testing.T) {
	if err := signAndVerifyMCPBinary(context.Background(), t.TempDir()); err == nil {
		t.Fatal("missing MCP executable was accepted")
	}
}

func TestGoogleLinkFlags(t *testing.T) {
	if got := googleLinkFlags(" ", ""); got != "" {
		t.Fatalf("empty values produced flags: %q", got)
	}
	want := "-X karte/internal/googlesync.defaultClientID=base64:aWQgInRlc3Qi -X karte/internal/googlesync.defaultClientSecret=base64:c3ludGhldGlj"
	if got := googleLinkFlags(`id "test"`, "synthetic"); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestPackageTemplateManifest(t *testing.T) {
	project := t.TempDir()
	source := filepath.Join(project, "templates", "karte_data_template")
	base := "data/asr/config.json"
	model := "data/asr/model.bin"
	manifest := ".mdsys/template-manifest.json"
	write := func(root, name, content string) {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(source, base, "base config")
	write(source, manifest, "stale manifest")
	write(filepath.Join(project, "karte_data"), base, "bundled config")
	write(filepath.Join(project, "karte_data"), model, "synthetic model")

	for _, tc := range []struct {
		name    string
		pack    func(string, string) error
		parent  string
		content map[string]string
	}{
		{"artifact", packageTemplateIntoArtifact, ".", map[string]string{base: "base config"}},
		{"bundle", packageTemplateIntoAppBundle, "Karte.app/Contents/Resources",
			map[string]string{base: "bundled config", model: "synthetic model"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			artifact := t.TempDir()
			if err := os.MkdirAll(filepath.Join(artifact, tc.parent), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := tc.pack(project, artifact); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(filepath.Join(artifact, tc.parent, "karte_data_template", manifest))
			if err != nil {
				t.Fatal(err)
			}
			var packaged struct {
				Version string
				Files   map[string]string
			}
			if err := json.Unmarshal(data, &packaged); err != nil {
				t.Fatal(err)
			}
			if len(packaged.Files) != len(tc.content) {
				t.Fatalf("unexpected manifest files: %v", packaged.Files)
			}
			for name, content := range tc.content {
				if got, want := packaged.Files[name], fmt.Sprintf("%x", sha256.Sum256([]byte(content))); got != want {
					t.Errorf("%s hash = %q, want %q", name, got, want)
				}
			}
			list, err := json.Marshal(packaged.Files)
			if err != nil {
				t.Fatal(err)
			}
			if want := fmt.Sprintf("%x", sha256.Sum256(list)); packaged.Version != want {
				t.Errorf("version = %q, want %q", packaged.Version, want)
			}
		})
	}
}
