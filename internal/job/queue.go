package job

import (
	"fmt"
	"path/filepath"
	"sync"
	"time"
)

// Queue runs Web Clip conversion jobs in the order they arrive.
type Queue struct {
	mu      sync.Mutex
	pending []queuedJob
	running bool
	closing bool
}

type queuedJob struct {
	service Service
	job     ClipJob
}

func (q *Queue) Enqueue(service Service, job ClipJob) {
	if !isWebClipMarkdownPath(job.MarkdownPath) || !isWebClipAssetDir(job.AssetDir) {
		return
	}
	job.MarkdownPath = filepath.ToSlash(job.MarkdownPath)
	job.AssetDir = filepath.ToSlash(job.AssetDir)

	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closing {
		return
	}
	q.pending = append(q.pending, queuedJob{service: service, job: job})
	if q.running {
		return
	}
	q.running = true
	go q.run()
}

// Close stops new submissions. Jobs already in the queue keep running.
func (q *Queue) Close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.closing = true
}

func (q *Queue) run() {
	time.Sleep(3 * time.Second)
	for {
		q.mu.Lock()
		if len(q.pending) == 0 {
			q.running = false
			q.mu.Unlock()
			return
		}
		next := q.pending[0]
		q.pending[0] = queuedJob{}
		q.pending = q.pending[1:]
		q.mu.Unlock()

		if err := next.service.Process(next.job, 250*time.Millisecond); err != nil {
			next.service.logError(fmt.Sprintf("Web Clip image conversion failed for %s: %v", next.job.AssetDir, err))
		}
	}
}
