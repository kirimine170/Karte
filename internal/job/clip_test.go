package job

import (
	"bytes"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestProcessClipImages(t *testing.T) {
	var pngData bytes.Buffer
	if err := png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}

	const original = "![image](assets/example/image.png)\n"
	const converted = "![image](assets/example/image.webp)\n"
	for _, tc := range []struct {
		name     string
		source   []byte
		existing []byte
		want     string
	}{
		{name: "updates Markdown", source: pngData.Bytes(), want: converted},
		{name: "keeps existing WebP", source: pngData.Bytes(), existing: []byte("existing WebP"), want: original},
		{name: "keeps failed source", source: []byte("invalid PNG"), want: original},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			conversion := ClipJob{
				MarkdownPath: "content/clips/example.md",
				AssetDir:     "content/clips/assets/example",
			}
			assetDir := filepath.Join(root, conversion.AssetDir)
			if err := os.MkdirAll(assetDir, 0o755); err != nil {
				t.Fatal(err)
			}
			markdown := filepath.Join(root, conversion.MarkdownPath)
			source := filepath.Join(assetDir, "image.png")
			target := filepath.Join(assetDir, "image.webp")
			write := func(path string, data []byte) {
				t.Helper()
				if err := os.WriteFile(path, data, 0o644); err != nil {
					t.Fatal(err)
				}
			}
			read := func(path string) []byte {
				t.Helper()
				data, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				return data
			}
			write(markdown, []byte(original))
			write(source, tc.source)
			if tc.existing != nil {
				write(target, tc.existing)
			}

			var calls []string
			service := Service{
				DataDir: root,
				EmitEvent: func(name string, data interface{}) {
					calls = append(calls, name)
					if name == "file-changed" && data != conversion.MarkdownPath {
						t.Errorf("file-changed path = %v, want %s", data, conversion.MarkdownPath)
					}
				},
				BuildSite: func() error {
					calls = append(calls, "build")
					return nil
				},
			}
			if err := service.Process(conversion, 0); err != nil {
				t.Fatal(err)
			}
			if got := string(read(markdown)); got != tc.want {
				t.Errorf("Markdown = %q, want %q", got, tc.want)
			}
			if !bytes.Equal(read(source), tc.source) {
				t.Error("source image changed")
			}

			switch {
			case tc.want == converted:
				data := read(target)
				if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
					t.Error("converted image is missing its WebP header")
				}
				if want := []string{"image-imported", "file-changed", "build"}; !reflect.DeepEqual(calls, want) {
					t.Errorf("calls = %v, want %v", calls, want)
				}
			case tc.existing != nil:
				if !bytes.Equal(read(target), tc.existing) {
					t.Error("existing WebP was overwritten")
				}
			default:
				if _, err := os.Stat(target); !os.IsNotExist(err) {
					t.Errorf("expected no WebP after failure, stat returned %v", err)
				}
			}
			if tc.want == original && len(calls) != 0 {
				t.Errorf("unexpected calls: %v", calls)
			}
		})
	}
}

func TestQueueRejectsJobsAfterClose(t *testing.T) {
	var queue Queue
	queue.Close()
	queue.Enqueue(Service{}, ClipJob{
		MarkdownPath: "content/clips/example.md",
		AssetDir:     "content/clips/assets/example",
	})

	queue.mu.Lock()
	defer queue.mu.Unlock()
	if queue.running || len(queue.pending) != 0 {
		t.Fatal("closed queue accepted a conversion job")
	}
}

func TestQueueRunsAcceptedJobAfterClose(t *testing.T) {
	var queue Queue
	processed := make(chan string, 1)
	service := Service{
		DataDir: t.TempDir(),
		LogError: func(message string) {
			processed <- message
		},
	}
	conversion := ClipJob{
		MarkdownPath: "content/clips/missing.md",
		AssetDir:     "content/clips/assets/example",
	}
	// The missing Markdown triggers the queue's error callback when the job runs.
	queue.Enqueue(service, conversion)
	queue.Close()

	select {
	case message := <-processed:
		if !strings.Contains(message, "stat clip markdown") {
			t.Errorf("unexpected conversion error: %s", message)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("accepted job did not run after closing the queue")
	}
}
