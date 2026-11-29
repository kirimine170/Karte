package main

import (
	"context"
	"errors"
	"os"
	"runtime"
	"testing"
	"time"

	"karte/internal/runtimepath"
)

func TestAppShutdownRepeated(t *testing.T) {
	baseline := runtime.NumGoroutine()

	for i := 0; i < 10; i++ {
		dataDir := t.TempDir()
		t.Setenv("KARTE_DATA_DIR", dataDir)
		app := NewApp()
		app.ephyV2ConfigRoot = t.TempDir()
		app.startup(nil) // The test has no Wails runtime.
		t.Cleanup(func() { app.shutdown(context.Background()) })
		if pid, err := runtimepath.ReadRuntimePID(dataDir); err != nil || pid != os.Getpid() {
			t.Fatalf("cycle %d: runtime PID = %d, %v", i, pid, err)
		}

		app.enqueueWebClipAssetConversion("content/clips/test.md", "content/clips/assets/test")
		ctx := app.workContext()
		app.recordingStopCh = make(chan struct{})
		app.recordingDone = make(chan struct{})
		app.isRecording = true
		go func() {
			defer close(app.recordingDone)
			segmentIndex := 0
			app.processRecordingSamples(ctx, &segmentIndex)
		}()

		concurrent := make(chan struct{})
		go func() {
			defer close(concurrent)
			app.shutdown(context.Background())
		}()
		app.shutdown(context.Background())
		<-concurrent
		assertAppReleased(t, app)

		if app.IsRecording() || app.recordingDone != nil {
			t.Fatal("recording processor remains active")
		}
		if app.webClipConversionRunning || len(app.webClipConversionQueue) != 0 {
			t.Fatal("Web Clip conversion work remains queued")
		}
		if _, err := runtimepath.ReadRuntimePID(dataDir); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("runtime PID remains after shutdown: %v", err)
		}
	}

	deadline := time.Now().Add(3 * time.Second)
	for runtime.NumGoroutine() > baseline+4 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if count := runtime.NumGoroutine(); count > baseline+4 {
		t.Fatalf("goroutines grew from %d to %d across shutdowns", baseline, count)
	}
}

func assertAppReleased(t *testing.T, app *App) {
	t.Helper()
	select {
	case <-app.lifetime.done:
	default:
		t.Fatal("application cleanup did not complete")
	}
	if app.launchWork(func(context.Context) {}) {
		t.Fatal("work was accepted after shutdown")
	}
}
