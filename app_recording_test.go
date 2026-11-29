package main

import (
	"context"
	"slices"
	"testing"
	"time"

	"karte/internal/audio"
)

type recordingRecognizer struct {
	entered chan struct{}
	resume  chan struct{}
	chunks  []float32
	flushed []float32
}

func (r *recordingRecognizer) ProcessAudio(samples []float32) (string, string, bool) {
	if len(r.chunks) == 0 {
		close(r.entered)
		<-r.resume
	}
	r.chunks = append(r.chunks, samples[0])
	return "", "", false
}

func (r *recordingRecognizer) Flush() string {
	r.flushed = slices.Clone(r.chunks)
	return ""
}

func (*recordingRecognizer) Reset() {}
func (*recordingRecognizer) Close() {}

func TestRecordingProcessorStop(t *testing.T) {
	for _, name := range []string{"recording stop", "application shutdown"} {
		t.Run(name, func(t *testing.T) {
			recognizer := &recordingRecognizer{
				entered: make(chan struct{}),
				resume:  make(chan struct{}),
			}
			t.Cleanup(func() {
				select {
				case <-recognizer.resume:
				default:
					close(recognizer.resume)
				}
			})
			frame := audio.RecordingFrameSize
			samples := make([]float32, frame*2)
			samples[0], samples[frame] = 1, 2
			stop := make(chan struct{})
			done := make(chan struct{})
			app := &App{
				realtimeService:  recognizer,
				recordingSamples: samples,
				recordingVAD:     audio.DefaultSimpleVAD(),
				recordingStopCh:  stop,
				recordingDone:    done,
				isRecording:      true,
			}
			ctx := app.workContext()
			go func() {
				defer close(done)
				segmentIndex := 0
				app.processRecordingSamples(ctx, &segmentIndex)
			}()
			waitRecordingSignal(t, recognizer.entered)

			// This frame arrives after the processor takes its first batch.
			app.recordingMu.Lock()
			app.recordingSamples = append(app.recordingSamples, 3)
			app.recordingMu.Unlock()

			if name == "application shutdown" {
				shutdownDone := make(chan struct{})
				go func() {
					defer close(shutdownDone)
					app.shutdown(context.Background())
				}()
				waitRecordingSignal(t, ctx.Done())
				close(recognizer.resume)
				waitRecordingSignal(t, shutdownDone)
				assertAppReleased(t, app)
				if !slices.Equal(recognizer.chunks, []float32{1}) || recognizer.flushed != nil {
					t.Fatalf("shutdown processed %v and flushed %v", recognizer.chunks, recognizer.flushed)
				}
				return
			}

			flushed := make(chan error, 1)
			go func() { flushed <- app.finishRecordingTranscription(ctx) }()
			waitRecordingSignal(t, stop)
			close(recognizer.resume)
			select {
			case err := <-flushed:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("timed out waiting for transcription")
			}
			if !slices.Equal(recognizer.flushed, []float32{1, 2, 3}) {
				t.Fatalf("Flush received chunks %v, want [1 2 3]", recognizer.flushed)
			}
		})
	}
}

func waitRecordingSignal(t *testing.T, signal <-chan struct{}) {
	t.Helper()
	select {
	case <-signal:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for recording processor")
	}
}
