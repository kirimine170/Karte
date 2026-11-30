//go:build !windows

package main

import (
	"context"
	"os/exec"
	"runtime"
)

func openPDFWithDefaultApp(ctx context.Context, path string) error {
	if runtime.GOOS != "darwin" {
		return nil
	}
	return exec.CommandContext(ctx, "open", path).Run()
}
