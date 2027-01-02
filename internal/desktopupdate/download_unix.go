//go:build !windows

package desktopupdate

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func userDownloads() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	if runtime.GOOS == "linux" {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if out, err := exec.CommandContext(ctx, "xdg-user-dir", "DOWNLOAD").Output(); err == nil {
			dir := strings.TrimSpace(string(out))
			if filepath.Clean(dir) == filepath.Clean(home) {
				return ""
			}
			return dir
		}
	}
	return filepath.Join(home, "Downloads")
}
