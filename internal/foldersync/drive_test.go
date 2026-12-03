package foldersync

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"
)

func skipRetryWait(t *testing.T) {
	t.Helper()
	original := waitRetry
	waitRetry = func(ctx context.Context, _ time.Duration) error {
		return ctx.Err()
	}
	t.Cleanup(func() { waitRetry = original })
}

func TestRequestRetriesTransientHTTPErrors(t *testing.T) {
	skipRetryWait(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if n < 3 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(server.Close)
	drive := NewDrive(server.Client(), "test", server.URL+"/files", server.URL+"/upload")
	raw, _, err := drive.request(context.Background(), http.MethodGet, drive.files+"/id", url.Values{"fields": {"id"}}, nil, "", "")
	if err != nil || string(raw) != `{"ok":true}` || calls.Load() != 3 {
		t.Fatalf("raw=%q calls=%d err=%v", raw, calls.Load(), err)
	}
}

func TestRequestRetriesConnectionErrors(t *testing.T) {
	skipRetryWait(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(server.Close)
	var calls atomic.Int32
	client := server.Client()
	base := client.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if calls.Add(1) == 1 {
			return nil, errors.New("connection refused")
		}
		return base.RoundTrip(req)
	})
	drive := NewDrive(client, "test", server.URL+"/files", server.URL+"/upload")
	raw, _, err := drive.request(context.Background(), http.MethodGet, drive.files+"/id", url.Values{}, nil, "", "")
	if err != nil || string(raw) != `{"ok":true}` || calls.Load() != 2 {
		t.Fatalf("raw=%q calls=%d err=%v", raw, calls.Load(), err)
	}
}

func TestRequestDoesNotRetryClientErrors(t *testing.T) {
	skipRetryWait(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(http.StatusBadRequest)
	}))
	t.Cleanup(server.Close)
	drive := NewDrive(server.Client(), "test", server.URL+"/files", server.URL+"/upload")
	_, _, err := drive.request(context.Background(), http.MethodPatch, drive.files+"/id", url.Values{}, bytes.NewReader([]byte(`{"trashed":true}`)), "application/json", "etag")
	if err == nil || calls.Load() != 1 {
		t.Fatalf("calls=%d err=%v", calls.Load(), err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestRequestDoesNotRetryCreateRequests(t *testing.T) {
	skipRetryWait(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(server.Close)
	drive := NewDrive(server.Client(), "test", server.URL+"/files", server.URL+"/upload")
	_, _, err := drive.request(context.Background(), http.MethodPost, drive.files, url.Values{"fields": {"id"}}, bytes.NewReader([]byte(`{"name":"notes"}`)), "application/json", "")
	if err == nil || calls.Load() != 1 {
		t.Fatalf("calls=%d err=%v", calls.Load(), err)
	}
}
