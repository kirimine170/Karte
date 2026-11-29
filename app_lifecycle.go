package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"karte/internal/audio"
	"karte/internal/runtimepath"
)

const shutdownTimeout = 5 * time.Second

type appLifetime struct {
	mu     sync.Mutex
	ctx    context.Context
	cancel context.CancelFunc
	work   sync.WaitGroup
	done   chan struct{}
}

func (a *App) workContext() context.Context {
	a.lifetime.mu.Lock()
	defer a.lifetime.mu.Unlock()
	return a.workContextLocked()
}

func (a *App) workContextLocked() context.Context {
	if a.lifetime.ctx == nil {
		parent := a.ctx
		if parent == nil {
			parent = context.Background()
		}
		a.lifetime.ctx, a.lifetime.cancel = context.WithCancel(parent)
	}
	return a.lifetime.ctx
}

func (a *App) beginWork() (context.Context, bool) {
	a.lifetime.mu.Lock()
	defer a.lifetime.mu.Unlock()
	// Hold the lock through Add so cancellation seals the group before Wait.
	ctx := a.workContextLocked()
	if ctx.Err() != nil {
		return ctx, false
	}
	a.lifetime.work.Add(1)
	return ctx, true
}

func (a *App) launchWork(run func(context.Context)) bool {
	ctx, ok := a.beginWork()
	if !ok {
		return false
	}
	go func() {
		defer a.lifetime.work.Done()
		run(ctx)
	}()
	return true
}

// shutdown is invoked by Wails when the app is closing.
func (a *App) shutdown(context.Context) {
	a.lifetime.mu.Lock()
	if a.lifetime.done == nil {
		a.workContextLocked()
		a.lifetime.cancel()
		a.lifetime.done = make(chan struct{})
		go a.releaseResources()
	}
	done := a.lifetime.done
	a.lifetime.mu.Unlock()

	timer := time.NewTimer(shutdownTimeout)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		log.Print("Timed out waiting for application cleanup")
	}
}

func (a *App) releaseResources() {
	defer close(a.lifetime.done)
	// Stop microphone input even while unrelated jobs are winding down.
	a.recordingOp.Lock()
	a.cleanupRecording()
	if err := audio.TerminatePortAudio(); err != nil {
		a.logError(fmt.Sprintf("Failed to terminate PortAudio: %v", err))
	}
	a.recordingOp.Unlock()

	a.lifetime.work.Wait()
	if a.googleSession != nil {
		a.googleSession.CloseIdleConnections()
	}

	a.asrMu.Lock()
	offline, realtime := a.asrService, a.realtimeService
	a.asrService, a.realtimeService = nil, nil
	a.asrMu.Unlock()
	if offline != nil {
		offline.Close()
	}
	if realtime != nil {
		realtime.Close()
	}
	if strings.TrimSpace(a.dataDir) != "" {
		if err := runtimepath.RemoveRuntimePID(a.dataDir, os.Getpid()); err != nil {
			a.logError(fmt.Sprintf("Failed to remove runtime identity: %v", err))
		}
	}
}

func waitDelay(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return ctx.Err() == nil
	}
}
