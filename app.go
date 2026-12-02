package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"karte/internal/accounting"
	"karte/internal/asr"
	"karte/internal/audio"
	"karte/internal/contextcore"
	"karte/internal/ephyoutbox"
	gitvcs "karte/internal/git"
	"karte/internal/googlesync"
	"karte/internal/job"
	"karte/internal/runtimepath"
	syncpkg "karte/internal/sync"

	"github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/plumbing/object"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App struct
type App struct {
	accountingMu      sync.Mutex
	accountingService *accounting.Service
	googleSession     *googlesync.Session
	googleDriveMu     sync.Mutex
	googleDriveCancel context.CancelFunc
	googleAutoSync    atomic.Pointer[googlesync.AutoSyncResult]

	ephyV2ConfigRoot string
	ctx              context.Context
	root             string
	dataDir          string
	logFilePath      string
	fs               FileSystem
	syncManager      *syncpkg.SyncManager
	vcs              *gitvcs.VCS
	asrService       *asr.Service
	realtimeService  *asr.RealtimeService // For real-time ASR with partial text support
	asrInitDone      chan struct{}
	// Recording fields
	recorder                *audio.Recorder
	recordingMu             sync.Mutex
	isRecording             bool
	recordingSamples        []float32 // Buffer for recording samples
	recordingVAD            *audio.SimpleVAD
	recordingSegment        *recordingSegment
	recordingWg             sync.WaitGroup // WaitGroup for recording processing goroutine
	recordingStopCh         chan struct{}  // Channel to stop recording processing
	recordingTranscriptPath string         // Path to transcript file (created at start)
	// NOTE: Multi-window support requires Wails v3 (currently in development)
	// Uncomment when upgrading to Wails v3:
	// presenter windows keyed by document id (e.g., "content/xxx.md")
	// presenters map[string]*Presenter

	// Window close control
	allowCloseMu   sync.Mutex
	allowCloseFlag bool

	clipQueue job.Queue

	ephyReviewMu     sync.Mutex
	ephySaveFile     func(path, content string) error
	ephyWriteReceipt func(store *ephyoutbox.Store, receipt ephyoutbox.Receipt) error

	contextProcessorMu sync.Mutex
	contextProcessor   *contextcore.Processor
}

// NOTE: Multi-window support requires Wails v3 (currently in development)
// Uncomment when upgrading to Wails v3:
// Presenter window context
// type Presenter struct {
// 	win   runtime.Window
// 	ctx   context.Context
// 	docID string
// }

// ---- Presenter multi-window APIs ----
// NOTE: Multi-window support requires Wails v3 (currently in development)
// Uncomment when upgrading to Wails v3:

// OpenPresenter opens or focuses a presenter window for the specified document id.
// docID should be a content path like "content/xxx.md".
// func (a *App) OpenPresenter(docID, title string) error {
// 	if docID == "" {
// 		return fmt.Errorf("docID is required")
// 	}
// 	if a.presenters == nil {
// 		a.presenters = make(map[string]*Presenter)
// 	}
// 	// If already exists, just focus
// 	if p, ok := a.presenters[docID]; ok && p != nil && p.win != nil {
// 		runtime.WindowShow(p.win)
// 		runtime.WindowFocus(p.win)
// 		return nil
// 	}
// 	// Create new window
// 	opts := &runtime.WindowOptions{
// 		Title:  fmt.Sprintf("Presenter - %s", title),
// 		Width:  1280,
// 		Height: 720,
// 		Center: true,
// 		URL:    "index.html#presenter",
// 	}
// 	win, wctx, err := runtime.NewWindow(a.ctx, opts)
// 	if err != nil {
// 		return fmt.Errorf("failed to create presenter window: %v", err)
// 	}
// 	p := &Presenter{win: win, ctx: wctx, docID: docID}
// 	a.presenters[docID] = p
// 	// cleanup on close
// 	runtime.WindowOnClose(wctx, func() {
// 		delete(a.presenters, docID)
// 	})
// 	// notify presenter window of doc id
// 	runtime.EventsEmit(wctx, "presenter:init", map[string]any{"docId": docID})
// 	return nil
// }

// UpdatePresenter pushes latest HTML and slide index to presenter window.
// func (a *App) UpdatePresenter(docID, html string, index, total int) {
// 	if a.presenters == nil {
// 		return
// 	}
// 	if p, ok := a.presenters[docID]; ok && p != nil {
// 		runtime.EventsEmit(p.ctx, "presenter:render", map[string]any{"html": html})
// 		runtime.EventsEmit(p.ctx, "presenter:slide", map[string]any{"index": index, "total": total})
// 	}
// }

// PresenterSlideChanged is invoked from presenter window to inform editor about slide change.
// func (a *App) PresenterSlideChanged(docID string, index int) {
// 	// Re-broadcast to main window(s)
// 	runtime.EventsEmit(a.ctx, "editor:slide", map[string]any{"docId": docID, "index": index})
// }

// FileItem represents a markdown file in the content directory
type FileItem struct {
	Path       string    `json:"path"`
	Title      string    `json:"title"`
	ModTime    time.Time `json:"modTime"`
	SearchText string    `json:"searchText,omitempty"`
}

// ImageItem represents an image file in the gallery
type ImageItem struct {
	Path         string    `json:"path"`
	Name         string    `json:"name"`
	Size         int64     `json:"size"`
	ModTime      time.Time `json:"modTime"`
	MetadataPath string    `json:"metadataPath,omitempty"`
	OriginalPath string    `json:"originalPath,omitempty"`
}

// CSVItem represents a CSV file in the gallery
type CSVItem struct {
	Path    string    `json:"path"`
	Name    string    `json:"name"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
}

// FileSystem abstracts file operations for easier testing.
type FileSystem interface {
	MkdirAll(path string, perm fs.FileMode) error
	Stat(name string) (fs.FileInfo, error)
	WriteFile(name string, data []byte, perm fs.FileMode) error
	OpenFile(name string, flag int, perm fs.FileMode) (io.WriteCloser, error)
}

// OSFileSystem provides FileSystem backed by the os package.
type OSFileSystem struct{}

func (OSFileSystem) MkdirAll(path string, perm fs.FileMode) error {
	return os.MkdirAll(path, perm)
}

func (OSFileSystem) Stat(name string) (fs.FileInfo, error) {
	return os.Stat(name)
}

func (OSFileSystem) WriteFile(name string, data []byte, perm fs.FileMode) error {
	return os.WriteFile(name, data, perm)
}

func (OSFileSystem) OpenFile(name string, flag int, perm fs.FileMode) (io.WriteCloser, error) {
	return os.OpenFile(name, flag, perm)
}

// NewApp creates a new App application struct with default dependencies.
func NewApp() *App {
	return NewAppWithFileSystem(OSFileSystem{})
}

// NewAppWithFileSystem creates a new App with the provided FileSystem.
func NewAppWithFileSystem(fs FileSystem) *App {
	return &App{fs: fs, googleSession: googlesync.NewDesktopSession()}
}

// IsTranslocated tells the editor whether to show the macOS startup notice.
func (a *App) IsTranslocated() bool {
	if goruntime.GOOS != "darwin" {
		return false
	}
	// The executable path also contains the directory holding the app bundle.
	exePath, err := os.Executable()
	return err == nil && runtimepath.Translocated(exePath)
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	// NOTE: Multi-window support requires Wails v3 (currently in development)
	// Uncomment when upgrading to Wails v3:
	// if a.presenters == nil {
	// 	a.presenters = make(map[string]*Presenter)
	// }
	// Determine base directory from executable location
	exePath, err := os.Executable()
	if err != nil {
		a.logError("executable path unavailable")
		return
	}
	exeDir := filepath.Dir(exePath)

	// Resolve the directory next to a macOS app bundle for the pointer and migration.
	// exeDir: .../Karte.app/Contents/MacOS
	// appBundleDir := .../Karte.app, appPlacedDir := parent directory of app bundle
	appPlacedDir := exeDir
	// Detect .app bundle structure
	if strings.HasSuffix(filepath.ToSlash(exeDir), "/Contents/MacOS") {
		contentsDir := filepath.Dir(exeDir)       // .../Contents
		appBundleDir := filepath.Dir(contentsDir) // .../Karte.app
		appPlacedDir = filepath.Dir(appBundleDir) // directory containing Karte.app
	}

	a.root = appPlacedDir

	// Allow explicitly overriding the runtime data directory for local development.
	if override := strings.TrimSpace(os.Getenv("KARTE_DATA_DIR")); override != "" {
		if absOverride, err := filepath.Abs(override); err == nil {
			a.root = filepath.Dir(absOverride)
			a.dataDir = absOverride
			a.logInfo(fmt.Sprintf("Using KARTE_DATA_DIR override: %s", a.dataDir))
		} else {
			a.logError(fmt.Sprintf("Invalid KARTE_DATA_DIR %q: %v", override, err))
			return
		}
	} else {
		// When running `wails dev`, the generated app lives under build/bin.
		// In that case prefer the repo-local karte_data so development uses real project data.
		if cwd, err := os.Getwd(); err == nil {
			devDataDir := filepath.Join(cwd, "karte_data")
			if strings.HasSuffix(filepath.ToSlash(appPlacedDir), "/build/bin") {
				if err := runtimepath.CheckDataDir(devDataDir); err != nil {
					a.writeOperationalLog("WARN", "Skipping development data directory: "+err.Error())
				} else if info, statErr := os.Stat(devDataDir); statErr == nil && info.IsDir() {
					a.root = cwd
					a.dataDir = devDataDir
					a.logInfo(fmt.Sprintf("Using development karte_data: %s", a.dataDir))
				}
			}
		}
	}

	if a.dataDir == "" {
		configuredDataDir, configured, configErr := runtimepath.ConfiguredDataDir(appPlacedDir)
		if configErr != nil && !errors.Is(configErr, runtimepath.ErrUnsafeDataDir) {
			configuredDataDir, configured, configErr = runtimepath.RecoverConfiguredDataDir(appPlacedDir)
			if configured {
				a.logInfo("Recovered persisted data directory pointer")
			}
		}
		if errors.Is(configErr, runtimepath.ErrUnsafeDataDir) {
			defer a.writeOperationalLog("WARN", "Ignoring .karte-data-dir: "+configErr.Error())
		} else if configErr != nil {
			a.logError("persisted data directory unavailable")
			return
		} else if configured {
			a.root = filepath.Dir(configuredDataDir)
			a.dataDir = configuredDataDir
			a.logInfo(fmt.Sprintf("Using persisted data directory: %s", a.dataDir))
		}
	}

	// Initialize the runtime data directory unless it was explicitly overridden
	// or resolved to the development workspace above.
	if a.dataDir == "" {
		userDir := os.Getenv("LOCALAPPDATA")
		if goruntime.GOOS == "darwin" {
			var err error
			userDir, err = os.UserConfigDir()
			if err != nil {
				a.writeOperationalLog("ERROR", "Application Support is unavailable")
				return
			}
		}
		defaultRoot, defaultDataDir, pathErr := runtimepath.DefaultDataDir(
			goruntime.GOOS,
			appPlacedDir,
			userDir,
		)
		if pathErr != nil {
			a.writeOperationalLog("ERROR", "Default data directory unavailable: "+pathErr.Error())
			return
		}
		a.root = defaultRoot
		a.dataDir = defaultDataDir

		var migrated bool
		var migrationErr error
		switch goruntime.GOOS {
		case "windows":
			migrated, migrationErr = runtimepath.MigrateLegacyDataDir(filepath.Join(appPlacedDir, "karte_data"), a.dataDir)
		case "darwin":
			migrated, migrationErr = runtimepath.MigrateMacDataDir(appPlacedDir, a.dataDir)
		}
		if migrationErr != nil {
			a.logError("legacy data directory migration failed")
		} else if migrated {
			defer a.writeOperationalLog("INFO", "Copied the old data directory and kept the original")
		}
	}
	if err := a.initializeDataDirectory(); err != nil {
		a.logError("data directory initialization failed")
		return
	}
	_, runtimePIDErr := runtimepath.WriteRuntimePID(a.dataDir, os.Getpid())
	if runtimePIDErr != nil {
		a.logError("runtime identity publication failed")
		return
	}
	a.logInfo("Published data-root runtime identity")
	if processor, processorErr := contextcore.NewProcessor(a.dataDir); processorErr != nil {
		a.logError(fmt.Sprintf("Failed to initialize Personal Context processor: %v", processorErr))
	} else {
		a.contextProcessor = processor
		go a.runContextProcessor(ctx)
	}

	driveCtx, cancelDrive := context.WithCancel(ctx)
	a.googleDriveCancel = cancelDrive
	go a.runGoogleDecisionSync(driveCtx)

	a.asrInitDone = make(chan struct{})
	go func() {
		if err := a.initASRService(); err != nil {
			a.logError("ASR initialization failed")
		} else if a.asrService != nil || a.realtimeService != nil {
			a.logInfo("ASR service initialized")
		}
		close(a.asrInitDone)
	}()

	a.logInfo(fmt.Sprintf("Karte started. root=%s dataDir=%s exeDir=%s", a.root, a.dataDir, exeDir))

	// Initialize sync manager (disabled for now - will be implemented with git integration)
	// a.syncManager = syncpkg.NewSyncManager(ctx, a.root)
	// if err := a.syncManager.Start(); err != nil {
	// 	runtime.LogError(ctx, fmt.Sprintf("Failed to start sync manager: %v", err))
	// }
}

// shutdown is invoked by Wails when the app is closing.
func (a *App) shutdown(ctx context.Context) {
	if a.googleDriveCancel != nil {
		a.googleDriveCancel()
	}
	a.clipQueue.Close()

	if a.asrService != nil {
		a.asrService.Close()
		a.asrService = nil
	}
	if a.realtimeService != nil {
		a.realtimeService.Close()
		a.realtimeService = nil
	}
	// Cleanup recording if active
	if a.isRecording {
		a.cleanupRecording()
	}
	if strings.TrimSpace(a.dataDir) != "" {
		if err := runtimepath.RemoveRuntimePID(a.dataDir, os.Getpid()); err != nil {
			a.logError(fmt.Sprintf("Failed to remove runtime identity: %v", err))
		}
	}
}

// initializeDataDirectory creates and initializes the karte_data directory structure
func (a *App) initializeDataDirectory() error {
	fsys := a.fs
	if fsys == nil {
		fsys = OSFileSystem{}
	}
	// Ensure base directory exists
	if err := fsys.MkdirAll(a.dataDir, 0755); err != nil {
		return fmt.Errorf("failed to create data directory: %v", err)
	}

	// Try to overlay template contents (if available)
	if templatePath := a.findTemplatePath(); templatePath != "" {
		if err := a.copyTemplateToDataDir(templatePath); err != nil {
			a.logError(fmt.Sprintf("Failed to overlay template %s: %v", templatePath, err))
		} else {
			a.logInfo(fmt.Sprintf("Overlaid karte_data_template from %s", templatePath))
		}
	}

	// Create subdirectories
	subdirs := []string{
		"content",
		filepath.Join("content", "transcripts"),
		"data",
		filepath.Join("data", "audio"),
		filepath.Join("data", "image"),
		filepath.Join("data", "csv"),
		filepath.Join("data", "asr"),
		"themes",
		"public",
		".mdsys",
		filepath.Join(".mdsys", "ephy", "outbox", "pending"),
		filepath.Join(".mdsys", "ephy", "outbox", "accepted"),
		filepath.Join(".mdsys", "ephy", "outbox", "rejected"),
		filepath.Join(".mdsys", "ephy", "outbox", "receipts"),
		filepath.Join(".mdsys", "ephy", "outbox", "transactions"),
	}
	for _, subdir := range subdirs {
		dirPath := filepath.Join(a.dataDir, subdir)
		if err := fsys.MkdirAll(dirPath, 0755); err != nil {
			return fmt.Errorf("failed to create subdirectory %s: %v", subdir, err)
		}
	}

	// Create default theme directory
	themeDir := filepath.Join(a.dataDir, "themes", "default")
	if err := fsys.MkdirAll(themeDir, 0755); err != nil {
		return fmt.Errorf("failed to create theme directory: %v", err)
	}

	// Create log directory
	logDir := filepath.Join(a.dataDir, "log")
	if err := fsys.MkdirAll(logDir, 0755); err != nil {
		return fmt.Errorf("failed to create log directory: %v", err)
	}
	a.logFilePath = filepath.Join(logDir, "app.log")

	// Create default files if they don't exist
	defaultFiles := map[string]string{
		filepath.Join(a.dataDir, "content", "README.md"): "# Welcome to Karte\n\nThis is your first document. Start writing!",
		filepath.Join(a.dataDir, ".mdsys", "index.json"): "{}",
		filepath.Join(a.dataDir, ".mdsys", "graph.json"): "{}",
		filepath.Join(a.dataDir, "data", "asr", "config.json"): `{
  "enabled": false,
  "sampleRate": 16000,
  "model": {
    "tokens": "",
    "encoder": "",
    "decoder": "",
    "joiner": ""
  },
  "decoding": {
    "method": "greedy_search"
  },
  "runtime": {
    "threads": 4,
    "provider": "cpu"
  }
}`,
	}

	for filePath, content := range defaultFiles {
		if _, err := fsys.Stat(filePath); os.IsNotExist(err) {
			if err := fsys.WriteFile(filePath, []byte(content), 0644); err != nil {
				return fmt.Errorf("failed to create default file %s: %v", filePath, err)
			}
		}
	}

	return a.initializeGitRepository()
}

// findTemplatePath finds the packaged karte_data_template directory.
func (a *App) findTemplatePath() string {
	exePath, err := os.Executable()
	if err != nil {
		return ""
	}
	exeDir := filepath.Dir(exePath)

	// Check if running inside .app bundle
	if strings.HasSuffix(filepath.ToSlash(exeDir), "/Contents/MacOS") {
		contentsDir := filepath.Dir(exeDir)       // .../Contents
		appBundleDir := filepath.Dir(contentsDir) // .../Karte.app
		templatePath := filepath.Join(appBundleDir, "Contents", "Resources", "karte_data_template")
		if _, err := os.Stat(templatePath); err == nil {
			return templatePath
		}
	}

	for _, templatePath := range []string{
		filepath.Join(exeDir, "karte_data_template"),
		filepath.Join(exeDir, "resources", "karte_data_template"),
	} {
		if info, err := os.Stat(templatePath); err == nil && info.IsDir() {
			return templatePath
		}
	}
	return ""
}

// copyTemplateToDataDir overlays karte_data_template onto karte_data.
// Existing user files are preserved (not overwritten) for user-owned areas.
func (a *App) copyTemplateToDataDir(templatePath string) error {
	return filepath.Walk(templatePath, func(srcPath string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		// Calculate relative path from template root
		relPath, err := filepath.Rel(templatePath, srcPath)
		if err != nil {
			return err
		}

		// Skip root directory
		if relPath == "." {
			return nil
		}

		dstPath := filepath.Join(a.dataDir, relPath)

		if info.IsDir() {
			return os.MkdirAll(dstPath, info.Mode())
		}

		if !a.shouldOverwriteTemplateFile(relPath) {
			return nil
		}

		// Copy file (overwrite to ensure template updates)
		srcFile, err := os.Open(srcPath)
		if err != nil {
			return err
		}
		defer srcFile.Close()

		dstFile, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode())
		if err != nil {
			return err
		}
		defer dstFile.Close()

		_, err = io.Copy(dstFile, srcFile)
		return err
	})
}

// shouldOverwriteTemplateFile decides whether template file should overwrite user data.
func (a *App) shouldOverwriteTemplateFile(relPath string) bool {
	normalized := filepath.ToSlash(relPath)
	// Preserve user-authored markdown/content/audio if file already exists
	if strings.HasPrefix(normalized, "content/") || strings.HasPrefix(normalized, "data/audio/") {
		if _, err := os.Stat(filepath.Join(a.dataDir, relPath)); err == nil {
			return false
		}
	}
	// Preserve user-configured ASR config.json if it already exists
	if normalized == "data/asr/config.json" {
		if _, err := os.Stat(filepath.Join(a.dataDir, relPath)); err == nil {
			return false
		}
	}
	// Everything else (themes, ASR models, default configs) gets overwritten
	return true
}

// initializeGitRepository initializes git repository in karte_data
func (a *App) initializeGitRepository() error {
	vcs, err := gitvcs.NewVCS(a.ctx, a.dataDir, a.logInfo)
	if err != nil {
		return fmt.Errorf("failed to initialize git repository: %v", err)
	}
	a.vcs = vcs

	// Make initial commit if repository is new
	_, err = vcs.Repository().Head()
	if err != nil {
		// No HEAD means it's a new repository, make initial commit
		worktree, err := vcs.Repository().Worktree()
		if err == nil {
			// Add all files
			if _, err := worktree.Add("."); err != nil {
				return err
			}
			if err := vcs.CheckAutomaticCommit(".gitignore"); err != nil {
				return err
			}
			// Make initial commit
			_, err = worktree.Commit("Initial commit", &git.CommitOptions{
				Author: &object.Signature{
					Name:  "Karte User",
					Email: "karte@localhost",
					When:  time.Now(),
				},
			})
			if err != nil {
				a.logError(fmt.Sprintf("Failed to make initial commit: %v", err))
				// Don't fail initialization if commit fails
			} else {
				a.logInfo("Created initial git commit")
			}
		}
	}

	return nil
}

func (a *App) emitEvent(name string, data interface{}) {
	if a != nil && a.ctx != nil {
		runtime.EventsEmit(a.ctx, name, data)
	}
}

// checkUnsavedBeforeClose emits an event to JS to check for unsaved changes
// JS will show a modal and call AllowClose() if user confirms closing
func (a *App) checkUnsavedBeforeClose() {
	runtime.EventsEmit(a.ctx, "check-unsaved-before-close", nil)
}

// AllowClose is called by JS after user confirms closing (save/discard)
// This allows the window to close after user interaction
func (a *App) AllowClose() {
	// Set flag to allow closing
	a.allowCloseMu.Lock()
	a.allowCloseFlag = true
	a.allowCloseMu.Unlock()

	// Quit the application
	// This will trigger OnBeforeClose again, but it will return false because allowCloseFlag is true
	runtime.Quit(a.ctx)
}
