package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	goruntime "runtime"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

var eventLogTokenPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9._-]{0,63}$`)

// logInfo records only the calling operation. The original message can contain
// Personal Context content and must not cross the logging boundary.
func (a *App) logInfo(_ string) {
	a.writeOperationalLog("INFO", operationalLogCaller(2))
}

// logError records only the calling operation. Error values can contain paths，
// titles，queries，or document content and therefore are deliberately discarded.
func (a *App) logError(_ string) {
	a.writeOperationalLog("ERROR", operationalLogCaller(2))
}

// LogJS records only JavaScript event level metadata. The supplied message is
// discarded because frontend errors and state may contain Personal Context data.
func (a *App) LogJS(level, msg string) {
	_ = msg
	switch strings.ToUpper(level) {
	case "ERROR", "ERR":
		a.writeOperationalLog("ERROR", "javascript")
	case "WARN", "WARNING":
		a.writeOperationalLog("WARN", "javascript")
	case "DEBUG":
		a.writeOperationalLog("DEBUG", "javascript")
	default:
		a.writeOperationalLog("INFO", "javascript")
	}
}

func operationalLogCaller(skip int) string {
	programCounter, _, _, ok := goruntime.Caller(skip)
	if !ok {
		return "unknown"
	}
	function := goruntime.FuncForPC(programCounter)
	if function == nil {
		return "unknown"
	}
	name := function.Name()
	if slash := strings.LastIndex(name, "/"); slash >= 0 {
		name = name[slash+1:]
	}
	var safe strings.Builder
	for _, character := range name {
		if character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' || character >= '0' && character <= '9' || strings.ContainsRune("._-", character) {
			safe.WriteRune(character)
		} else {
			safe.WriteByte('_')
		}
		if safe.Len() >= 96 {
			break
		}
	}
	if safe.Len() == 0 {
		return "unknown"
	}
	return safe.String()
}

func (a *App) writeOperationalLog(level, operation string) {
	message := "operation=" + operation
	if a.ctx != nil {
		switch level {
		case "ERROR":
			runtime.LogError(a.ctx, message)
		case "WARN":
			runtime.LogWarning(a.ctx, message)
		case "DEBUG":
			runtime.LogDebug(a.ctx, message)
		default:
			runtime.LogInfo(a.ctx, message)
		}
	}
	a.appendLog(level, message)
}

func (a *App) appendLog(level, msg string) {
	if a.logFilePath == "" {
		return
	}
	// Prepend timestamp
	line := fmt.Sprintf("%s [%s] %s\n", time.Now().Format(time.RFC3339), level, msg)
	fs := a.fs
	if fs == nil {
		fs = OSFileSystem{}
	}
	f, err := fs.OpenFile(a.logFilePath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		log.Printf("operational log unavailable")
		return
	}
	defer f.Close()
	if privateFile, ok := f.(interface{ Chmod(os.FileMode) error }); ok {
		_ = privateFile.Chmod(0o600)
	}
	_, _ = f.Write([]byte(line))
}

// logPrivate deliberately discards content-bearing diagnostics. Personal Context
// titles，paths，doc_id values，tags，links，and bodies must never reach durable logs.
func (a *App) logPrivate(_ string) {}

const maxFrontendEventLogBytes = 1024 * 1024

type frontendEventLog struct {
	Component string          `json:"component"`
	Action    string          `json:"action"`
	State     json.RawMessage `json:"state,omitempty"`
	Timestamp int64           `json:"timestamp"`
}

type persistedEventLog struct {
	Component string `json:"component"`
	Action    string `json:"action"`
	Timestamp int64  `json:"timestamp"`
}

// SaveEventLogs persists only stable event metadata. Frontend state can contain
// queries，paths，candidate IDs，or error text，so it is never written to disk.
func (a *App) SaveEventLogs(logsJson string) (bool, error) {
	if logsJson == "" {
		return false, fmt.Errorf("logs data is empty")
	}
	if len(logsJson) > maxFrontendEventLogBytes {
		return false, fmt.Errorf("logs data exceeds size limit")
	}
	var incoming []frontendEventLog
	decoder := json.NewDecoder(strings.NewReader(logsJson))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&incoming); err != nil {
		return false, fmt.Errorf("logs data is invalid")
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return false, fmt.Errorf("logs data contains trailing JSON")
	}
	if len(incoming) == 0 || len(incoming) > 10000 {
		return false, fmt.Errorf("logs data has an invalid record count")
	}
	logs := make([]persistedEventLog, 0, len(incoming))
	for _, event := range incoming {
		if !eventLogTokenPattern.MatchString(event.Component) || !eventLogTokenPattern.MatchString(event.Action) || event.Timestamp <= 0 {
			return false, fmt.Errorf("logs data contains invalid metadata")
		}
		logs = append(logs, persistedEventLog{Component: event.Component, Action: event.Action, Timestamp: event.Timestamp})
	}
	encoded, err := json.MarshalIndent(logs, "", "  ")
	if err != nil {
		return false, fmt.Errorf("failed to encode event log metadata")
	}
	encoded = append(encoded, '\n')

	// Create .mdsys directory if it doesn't exist
	mdsysDir := filepath.Join(a.dataDir, ".mdsys")
	if err := os.MkdirAll(mdsysDir, 0700); err != nil {
		return false, fmt.Errorf("failed to create .mdsys directory: %w", err)
	}

	// Generate filename with timestamp
	timestamp := time.Now().UTC().Format("20060102_150405.000000000")
	logFilePath := filepath.Join(mdsysDir, fmt.Sprintf("event-logs_%s.json", timestamp))

	// Write logs to file
	if err := os.WriteFile(logFilePath, encoded, 0600); err != nil {
		return false, fmt.Errorf("failed to write event logs file: %w", err)
	}

	a.logInfo(fmt.Sprintf("Saved %d event log metadata records", len(logs)))
	return true, nil
}
