package desktopupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

const (
	manifestURL = "https://karte.hacksick.com/desktop/latest.json"
	maxManifest = 64 << 10
)

var ErrUnpublished = errors.New("まだ公開された版はありません．")

type Client struct {
	Transport http.RoundTripper
}

func (c Client) get(ctx context.Context, rawURL string, timeout time.Duration, asset bool) (*http.Response, error) {
	if !AllowedURL(rawURL) {
		return nil, errors.New("配信元の URL が不正です．")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, errors.New("配信元へのリクエストを作れませんでした．")
	}
	if asset {
		req.Header.Set("Accept-Encoding", "identity")
	}
	client := http.Client{
		Transport: c.Transport,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 || !allowedURL(req.URL, asset) {
				return errors.New("配信先への転送が許可されていません．")
			}
			// GitHub の配信 URL に含まれるクエリを別の配信先に渡さない．
			req.Header.Del("Referer")
			return nil
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		// net/http のエラーに含まれる配信用の一時 URL は表示しない．
		return nil, errors.New("配信先に接続できませんでした．")
	}
	return resp, nil
}

func (c Client) Check(ctx context.Context) (Release, error) {
	resp, err := c.get(ctx, manifestURL, 10*time.Second, false)
	if err != nil {
		return Release{}, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusNotFound:
		return Release{}, ErrUnpublished
	case http.StatusOK:
	default:
		return Release{}, statusError(resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxManifest+1))
	if err != nil {
		return Release{}, errors.New("配布情報を読み取れませんでした．")
	}
	if len(data) > maxManifest {
		return Release{}, errors.New("配布情報が大きすぎます．")
	}
	return parseManifest(data)
}

// Download は検証が終わった ZIP のパスを返す．parent は既存の保存先を指定する．
func (c Client) Download(ctx context.Context, asset Asset, parent string, progress func(int64)) (string, error) {
	if err := asset.validate(); err != nil {
		return "", err
	}
	resp, err := c.get(ctx, asset.URL, 15*time.Minute, true)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", statusError(resp.StatusCode)
	}
	if resp.ContentLength >= 0 && resp.ContentLength != asset.Size {
		return "", errors.New("ダウンロードのサイズが配布情報と一致しません．")
	}

	dir, err := os.MkdirTemp(parent, "Karte-")
	if err != nil {
		return "", errors.New("保存用のフォルダを作れませんでした．")
	}
	saved := false
	defer func() {
		if !saved {
			_ = os.Remove(dir)
		}
	}()
	file, err := os.CreateTemp(dir, ".download-*")
	if err != nil {
		return "", errors.New("一時ファイルを作れませんでした．")
	}
	defer os.Remove(file.Name())
	defer file.Close()

	hash := sha256.New()
	writer := &downloadWriter{Writer: io.MultiWriter(file, hash), progress: progress}
	size, err := io.Copy(writer, io.LimitReader(resp.Body, asset.Size))
	if err != nil {
		return "", errors.New("ダウンロードが途中で止まりました．")
	}
	var extra [1]byte
	if _, err := io.ReadFull(resp.Body, extra[:]); size != asset.Size || err == nil {
		return "", errors.New("ダウンロードのサイズが配布情報と一致しません．")
	} else if err != io.EOF {
		return "", errors.New("ダウンロードが途中で止まりました．")
	}
	if hex.EncodeToString(hash.Sum(nil)) != asset.SHA256 {
		return "", errors.New("ダウンロードの SHA-256 が配布情報と一致しません．")
	}
	if err := file.Close(); err != nil {
		return "", errors.New("ダウンロードしたファイルを閉じられませんでした．")
	}
	final := filepath.Join(dir, asset.Name)
	if err := os.Rename(file.Name(), final); err != nil {
		return "", errors.New("検証したファイルを保存できませんでした．")
	}
	saved = true
	return final, nil
}

type downloadWriter struct {
	io.Writer
	progress func(int64)
	total    int64
}

func (w *downloadWriter) Write(p []byte) (int, error) {
	n, err := w.Writer.Write(p)
	w.total += int64(n)
	if w.progress != nil {
		w.progress(w.total)
	}
	return n, err
}

func statusError(code int) error {
	return fmt.Errorf("配信先から HTTP %d が返りました．", code)
}
