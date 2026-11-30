//go:build unix

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"karte/internal/accounting/receipt/ocr"
	"karte/internal/audio"
)

func TestAppShutdownReapsChildren(t *testing.T) {
	cases := []struct {
		name string
		env  string
		run  func(context.Context, string) error
	}{
		{"ffmpeg decode", "KARTE_FFMPEG_BINARY", func(ctx context.Context, dir string) error {
			_, cleanup, err := audio.ConvertToPCM16Wav(ctx, filepath.Join(dir, "test.m4a"), 16000)
			if cleanup != nil {
				cleanup()
			}
			return err
		}},
		{"ffmpeg encode", "KARTE_FFMPEG_BINARY", func(ctx context.Context, dir string) error {
			return audio.EncodePCMToM4A(ctx, []float32{0}, 16000, filepath.Join(dir, "test.m4a"))
		}},
		{"OCR", "RECEIPT_OCR_PYTHON", func(ctx context.Context, dir string) error {
			worker := ocr.NewWorkerManager(ctx, dir, dir, time.Minute, nil)
			defer worker.Close()
			return worker.Start(ctx)
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			pidFile := filepath.Join(dir, "pid")
			t.Setenv("KARTE_TEST_CHILD_PID", pidFile)
			binary := filepath.Join(dir, "worker")
			script := "#!/bin/sh\nprintf '%s\\n' \"$$\" > \"$KARTE_TEST_CHILD_PID\"\nexec sleep 60\n"
			if err := os.WriteFile(binary, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv(tc.env, binary)

			for i := 0; i < 3; i++ {
				t.Setenv("KARTE_DATA_DIR", t.TempDir())
				app := NewApp()
				app.ephyV2ConfigRoot = t.TempDir()
				app.startup(nil)
				t.Cleanup(func() { app.shutdown(context.Background()) })
				result := make(chan error, 1)
				if !app.launchWork(func(ctx context.Context) { result <- tc.run(ctx, dir) }) {
					t.Fatal("work was rejected before shutdown")
				}
				pid := waitForChildPID(t, pidFile)

				app.shutdown(context.Background())
				assertAppReleased(t, app)
				if err := <-result; err == nil {
					t.Fatal("child command completed successfully after cancellation")
				}
				if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
					t.Fatalf("child %d still exists after shutdown: %v", pid, err)
				}
				if err := os.Remove(pidFile); err != nil {
					t.Fatal(err)
				}
			}
			entries, err := os.ReadDir(dir)
			if err != nil {
				t.Fatal(err)
			}
			if len(entries) != 1 || entries[0].Name() != filepath.Base(binary) {
				t.Fatalf("files left by canceled work: %v", entries)
			}
		})
	}
}

func waitForChildPID(t *testing.T, path string) int {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if data, err := os.ReadFile(path); err == nil {
			if pid, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil && pid > 0 {
				return pid
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("child did not report its PID")
	return 0
}
