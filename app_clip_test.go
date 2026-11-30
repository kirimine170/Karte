package main

import (
	"time"

	"karte/internal/job"
)

type webClipConversionJob = job.ClipJob

func (a *App) processWebClipConversionJob(conversion webClipConversionJob, delay time.Duration) error {
	return a.jobService().Process(conversion, delay)
}

func (a *App) convertImageFileToWebP(source, target, extension string) error {
	return job.ConvertImageFileToWebP(source, target, extension)
}
