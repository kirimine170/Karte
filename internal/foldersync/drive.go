package foldersync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"path"
	"strings"
	"time"
)

const (
	folderMIME  = "application/vnd.google-apps.folder"
	fileFields  = "id,name,mimeType,parents,trashed,driveId,version,sha256Checksum"
	maxFileSize = 128 << 20
)

type remoteFile struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	MIME    string   `json:"mimeType"`
	Parents []string `json:"parents"`
	Trashed bool     `json:"trashed"`
	DriveID string   `json:"driveId"`
	Version string   `json:"version"`
	Hash    string   `json:"sha256Checksum"`
}

type Drive struct {
	client *http.Client
	token  string
	files  string
	upload string
}

func NewDrive(client *http.Client, token, files, upload string) *Drive {
	return &Drive{client: client, token: token, files: files, upload: upload}
}

const maxDriveAttempts = 4

func defaultWaitRetry(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

var waitRetry = defaultWaitRetry

func retryDelay(attempt int, retryAfter string) time.Duration {
	if seconds, err := time.ParseDuration(retryAfter + "s"); err == nil && seconds > 0 {
		if seconds > 5*time.Second {
			return 5 * time.Second
		}
		return seconds
	}
	delay := 200 * time.Millisecond * time.Duration(1<<((attempt-1)*2))
	if delay > 2*time.Second {
		return 2 * time.Second
	}
	return delay
}

func transientStatus(status int) bool {
	return status == http.StatusTooManyRequests || status == http.StatusInternalServerError ||
		status == http.StatusBadGateway || status == http.StatusServiceUnavailable ||
		status == http.StatusGatewayTimeout
}

func (d *Drive) request(ctx context.Context, method, endpoint string, query url.Values, body io.Reader, contentType, etag string) ([]byte, http.Header, error) {
	query.Set("supportsAllDrives", "true")
	var payload []byte
	if body != nil {
		var err error
		payload, err = io.ReadAll(body)
		if err != nil {
			return nil, nil, err
		}
	}
	var last error
	for attempt := 1; attempt <= maxDriveAttempts; attempt++ {
		var reader io.Reader
		if payload != nil {
			reader = bytes.NewReader(payload)
		}
		raw, header, retryAfter, transient, err := d.doRequest(ctx, method, endpoint, query, reader, contentType, etag)
		if err == nil {
			return raw, header, nil
		}
		last = err
		if !transient || method == http.MethodPost || attempt == maxDriveAttempts {
			return nil, nil, last
		}
		if err := waitRetry(ctx, retryDelay(attempt, retryAfter)); err != nil {
			return nil, nil, last
		}
	}
	return nil, nil, last
}

func (d *Drive) doRequest(ctx context.Context, method, endpoint string, query url.Values, body io.Reader, contentType, etag string) ([]byte, http.Header, string, bool, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint+"?"+query.Encode(), body)
	if err != nil {
		return nil, nil, "", false, err
	}
	req.Header.Set("Authorization", "Bearer "+d.token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	res, err := d.client.Do(req)
	if err != nil {
		return nil, nil, "", true, errors.New("Google Driveに接続できません")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20))
		return nil, nil, res.Header.Get("Retry-After"), transientStatus(res.StatusCode),
			fmt.Errorf("共有フォルダの処理に失敗しました（HTTP %d）", res.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxFileSize+1))
	if err != nil || len(raw) > maxFileSize {
		return nil, nil, "", false, errors.New("共有フォルダのファイルを読み込めません。上限は128 MiBです")
	}
	return raw, res.Header, "", false, nil
}

func (d *Drive) metadata(ctx context.Context, id string) (remoteFile, string, error) {
	if !idPattern.MatchString(id) {
		return remoteFile{}, "", errors.New("Google DriveのIDが正しくありません")
	}
	raw, header, err := d.request(ctx, http.MethodGet, d.files+"/"+id, url.Values{"fields": {fileFields}}, nil, "", "")
	var file remoteFile
	if err == nil {
		err = json.Unmarshal(raw, &file)
		if err == nil && file.ID != id {
			err = errors.New("Google Driveから別のファイルが返されました")
		}
	}
	return file, header.Get("ETag"), err
}

func (d *Drive) folder(ctx context.Context, id string) (remoteFile, error) {
	file, _, err := d.metadata(ctx, id)
	if err == nil && (file.MIME != folderMIME || file.Trashed) {
		err = errors.New("使えるGoogle Driveのフォルダを指定してください")
	}
	return file, err
}

func (d *Drive) children(ctx context.Context, parent remoteFile, visit func(remoteFile) error) error {
	query := url.Values{
		"q":                         {"'" + parent.ID + "' in parents and trashed = false"},
		"includeItemsFromAllDrives": {"true"}, "spaces": {"drive"},
		"fields":   {"nextPageToken,incompleteSearch,files(" + fileFields + ")"},
		"pageSize": {"1000"},
	}
	if parent.DriveID != "" {
		query.Set("corpora", "drive")
		query.Set("driveId", parent.DriveID)
	}
	pages := map[string]bool{}
	for {
		raw, _, err := d.request(ctx, http.MethodGet, d.files, query, nil, "", "")
		if err != nil {
			return err
		}
		var page struct {
			Files      []remoteFile `json:"files"`
			Next       string       `json:"nextPageToken"`
			Incomplete bool         `json:"incompleteSearch"`
		}
		if err := json.Unmarshal(raw, &page); err != nil {
			return err
		}
		if page.Incomplete || pages[page.Next] {
			return errors.New("共有フォルダの一覧を最後まで取得できませんでした")
		}
		for _, child := range page.Files {
			if !idPattern.MatchString(child.ID) || child.Trashed || !hasParent(child, parent.ID) {
				return errors.New("共有フォルダの一覧に正しくない項目があります")
			}
			if err := visit(child); err != nil {
				return err
			}
		}
		if page.Next == "" {
			return nil
		}
		pages[page.Next] = true
		query.Set("pageToken", page.Next)
	}
}

func hasParent(file remoteFile, id string) bool {
	return len(file.Parents) == 1 && file.Parents[0] == id
}

func (d *Drive) unchanged(ctx context.Context, file remoteFile, parent string) (string, error) {
	current, etag, err := d.metadata(ctx, file.ID)
	if err == nil && (current.Trashed || !hasParent(current, parent) || current.Name != file.Name ||
		current.MIME != file.MIME || current.Version != file.Version || current.Hash != file.Hash) {
		err = errors.New("同期中にGoogle Driveのファイルが変わりました")
	}
	return etag, err
}

func (d *Drive) download(ctx context.Context, file remoteFile, parent string) ([]byte, error) {
	_, err := d.unchanged(ctx, file, parent)
	if err != nil {
		return nil, err
	}
	raw, _, err := d.request(ctx, http.MethodGet, d.files+"/"+file.ID, url.Values{"alt": {"media"}}, nil, "", "")
	if err != nil {
		return nil, err
	}
	_, err = d.unchanged(ctx, file, parent)
	return raw, err
}

func (d *Drive) createFolder(ctx context.Context, parent remoteFile, name string) (remoteFile, error) {
	body, err := json.Marshal(map[string]any{"name": name, "mimeType": folderMIME, "parents": []string{parent.ID}})
	if err != nil {
		return remoteFile{}, err
	}
	raw, _, err := d.request(ctx, http.MethodPost, d.files, url.Values{"fields": {fileFields}}, bytes.NewReader(body), "application/json", "")
	var created remoteFile
	if err == nil {
		err = json.Unmarshal(raw, &created)
		if err == nil && (!idPattern.MatchString(created.ID) || created.Name != name || created.MIME != folderMIME || !hasParent(created, parent.ID)) {
			err = errors.New("作成したGoogle Driveのフォルダを確認できません")
		}
	}
	return created, err
}

func (d *Drive) uploadFile(ctx context.Context, parent remoteFile, file remoteFile, name string, data []byte, etag string) (string, error) {
	endpoint, method := d.upload, http.MethodPost
	contentType := file.MIME
	if file.ID == "" {
		ext := strings.ToLower(path.Ext(name))
		switch ext {
		case ".md", ".markdown":
			contentType = "text/markdown"
		default:
			contentType = mime.TypeByExtension(ext)
		}
		if contentType == "" {
			contentType = "application/octet-stream"
		}
	}
	meta := map[string]any{"name": name, "mimeType": contentType}
	if file.ID == "" {
		meta["parents"] = []string{parent.ID}
	} else {
		endpoint += "/" + file.ID
		method = http.MethodPatch
	}
	var body bytes.Buffer
	multi := multipart.NewWriter(&body)
	part, err := multi.CreatePart(textproto.MIMEHeader{"Content-Type": {"application/json; charset=UTF-8"}})
	if err != nil {
		return "", err
	}
	if err := json.NewEncoder(part).Encode(meta); err != nil {
		return "", err
	}
	part, err = multi.CreatePart(textproto.MIMEHeader{"Content-Type": {contentType}})
	if err != nil {
		return "", err
	}
	if _, err := part.Write(data); err != nil {
		return "", err
	}
	if err := multi.Close(); err != nil {
		return "", err
	}
	raw, _, err := d.request(ctx, method, endpoint, url.Values{"uploadType": {"multipart"}, "fields": {"id"}}, &body, "multipart/related; boundary="+multi.Boundary(), etag)
	var result remoteFile
	if err == nil {
		err = json.Unmarshal(raw, &result)
		if err == nil && (!idPattern.MatchString(result.ID) || (file.ID != "" && result.ID != file.ID)) {
			err = errors.New("アップロードしたファイルを確認できません")
		}
	}
	return result.ID, err
}

func (d *Drive) trash(ctx context.Context, file remoteFile, etag string) error {
	_, _, err := d.request(ctx, http.MethodPatch, d.files+"/"+file.ID, url.Values{"fields": {"id"}}, bytes.NewBufferString(`{"trashed":true}`), "application/json", etag)
	return err
}

// lineage lists a folder, its parents up to the root, and its shared drive.
func (d *Drive) lineage(ctx context.Context, id string) ([]string, error) {
	seen := map[string]bool{}
	var chain []string
	for current := id; current != "" && !seen[current] && len(chain) < 64; {
		seen[current] = true
		chain = append(chain, current)
		file, _, err := d.metadata(ctx, current)
		if err != nil {
			return nil, err
		}
		if file.DriveID != "" && !seen[file.DriveID] {
			seen[file.DriveID] = true
			chain = append(chain, file.DriveID)
		}
		current = ""
		if len(file.Parents) > 0 && file.Parents[0] != file.DriveID {
			current = file.Parents[0]
		}
	}
	return chain, nil
}
