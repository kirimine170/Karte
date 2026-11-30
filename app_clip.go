package main

import (
	"fmt"

	"karte/internal/clip"
	"karte/internal/job"
)

// ClipURL imports a web article URL as a Markdown document under content/clips.
func (a *App) ClipURL(req clip.ClipRequest) (clip.ClipResult, error) {
	if a == nil {
		return clip.ClipResult{}, fmt.Errorf("app is not initialized")
	}
	if a.dataDir == "" {
		return clip.ClipResult{}, fmt.Errorf("dataDir is not initialized")
	}

	service := clip.Service{DataDir: a.dataDir}
	result, err := service.ClipURL(a.ctx, req)
	if err != nil {
		a.logError(fmt.Sprintf("ClipURL failed for %s: %v", req.URL, err))
		return clip.ClipResult{}, err
	}

	a.logInfo(fmt.Sprintf("ClipURL: imported %s to %s", result.SourceURL, result.MarkdownPath))
	if err := a.BuildSite(); err != nil {
		a.logError("site build failed after web clip")
	}
	a.emitEvent("file-changed", result.MarkdownPath)
	a.clipQueue.Enqueue(a.jobService(), job.ClipJob{
		MarkdownPath: result.MarkdownPath,
		AssetDir:     result.AssetDir,
	})
	return result, nil
}

func (a *App) jobService() job.Service {
	return job.Service{
		DataDir:   a.dataDir,
		BuildSite: a.BuildSite,
		EmitEvent: a.emitEvent,
		LogError:  a.logError,
	}
}

func (a *App) webClipMetadataFromManifest(relImagePath string) map[string]interface{} {
	return a.jobService().MetadataFromManifest(relImagePath)
}
