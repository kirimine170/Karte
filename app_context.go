package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"karte/internal/contextcore"
	"karte/internal/ephyrecordsv2"
)

func (a *App) runContextProcessor(ctx context.Context) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	var nextIntake time.Time
	for {
		if summary, err := a.ProcessContextRequests(); err != nil {
			a.logError(fmt.Sprintf("Personal Context request processing failed: %v", err))
		} else if summary.Processed > 0 || summary.Failed > 0 {
			a.logInfo(fmt.Sprintf("Personal Context requests processed=%d failed=%d", summary.Processed, summary.Failed))
		}
		if time.Now().After(nextIntake) {
			if err := a.processInbox(); err != nil {
				a.logError(fmt.Sprintf("Inbox processing failed: %v", err))
			}
			nextIntake = time.Now().Add(5 * time.Second)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// ProcessContextRequests runs the same Karte-owned search／read processor used
// by the background loop. The response contains counts only and never query or
// document text，so callers can expose it as a safe diagnostic action.
func (a *App) ProcessContextRequests() (contextcore.ProcessSummary, error) {
	a.contextProcessorMu.Lock()
	defer a.contextProcessorMu.Unlock()
	if a.contextProcessor == nil {
		if strings.TrimSpace(a.dataDir) == "" {
			return contextcore.ProcessSummary{}, fmt.Errorf("Personal Context processor is not initialized")
		}
		processor, err := contextcore.NewProcessor(a.dataDir)
		if err != nil {
			return contextcore.ProcessSummary{}, err
		}
		a.contextProcessor = processor
	}
	legacy, err := a.contextProcessor.ProcessPending(20)
	if err != nil {
		return legacy, err
	}
	service, err := ephyrecordsv2.New(a.dataDir, a.ephyV2ConfigRoot)
	if err != nil {
		return legacy, err
	}
	current, err := service.ProcessPending(20)
	legacy.Processed += current.Processed + current.Recovered
	legacy.Failed += current.Failed
	return legacy, err
}
