package personalsync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
)

const DefaultBase = "https://karte.hacksick.com"

var (
	handlePattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	keyPattern    = regexp.MustCompile(`^kp_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$`)
	errMissing    = errors.New("Personal にノートが見つかりません．")
	errConflict   = errors.New("Personal のノートが同期中に更新されました．")
)

type connection struct {
	Base   string `json:"base"`
	Handle string `json:"handle"`
	Key    string `json:"key"`
}

func parseBase(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err == nil && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" {
		host := strings.ToLower(u.Hostname())
		if u.Scheme == "https" || (u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1")) {
			u.Host = strings.ToLower(u.Host)
			if u.Port() == "443" && u.Scheme == "https" {
				u.Host = strings.TrimSuffix(u.Host, ":443")
			}
			return u, nil
		}
	}
	return nil, errors.New("接続先には HTTPS の URL を入力してください．")
}

func configure(base, id, key string, saved connection) (connection, error) {
	base = strings.TrimSpace(base)
	id = strings.TrimSpace(id)
	key = strings.TrimSpace(key)
	if strings.Contains(id, "://") {
		u, err := parseBase(id)
		if err != nil {
			return connection{}, err
		}
		id = strings.TrimSuffix(u.Path, "/")
		if !strings.HasPrefix(id, "/@") {
			return connection{}, errors.New("個人 ID の URL は /@ から始まるページを指定してください．")
		}
		id = strings.TrimPrefix(id, "/")
		origin := u.Scheme + "://" + u.Host
		if base == "" {
			base = origin
		} else {
			target, err := parseBase(base)
			if err != nil || target.Scheme+"://"+target.Host != origin {
				return connection{}, errors.New("接続先と個人 ID の URL のホストをそろえてください．")
			}
		}
	}
	if base == "" {
		base = DefaultBase
	}
	u, err := parseBase(base)
	if err != nil {
		return connection{}, err
	}
	base = strings.TrimRight(u.String(), "/")
	id = strings.ToLower(strings.TrimPrefix(id, "@"))
	if len(id) < 3 || len(id) > 32 || !handlePattern.MatchString(id) {
		return connection{}, errors.New("個人 ID を確認してください．")
	}
	if key == "" && base == saved.Base && id == saved.Handle {
		key = saved.Key
	}
	if !keyPattern.MatchString(key) {
		return connection{}, errors.New("kp_ で始まる個人キーを入力してください．")
	}
	return connection{Base: base, Handle: id, Key: key}, nil
}

type note struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

func (n note) normalized() note {
	// JavaScript の trim と同じ空白を扱う．
	n.Title = strings.TrimFunc(n.Title, func(r rune) bool {
		return unicode.Is(unicode.Zs, r) || strings.ContainsRune("\t\n\v\f\r\u2028\u2029\ufeff", r)
	})
	n.Body = strings.ReplaceAll(n.Body, "\r\n", "\n")
	return n
}

type version struct {
	ID        string `json:"doc_id,omitempty"`
	UpdatedAt string `json:"updated_at,omitempty"`
}

type document struct {
	note
	version
}

type client struct {
	connection
	http *http.Client
}

func newClient(conn connection) client {
	return client{conn, &http.Client{
		Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}
}

func (c client) request(ctx context.Context, method, id, query string, input, output any) error {
	endpoint := c.Base + "/@" + c.Handle + "/api/docs"
	if id != "" {
		endpoint += "/" + url.PathEscape(id)
	}
	var body io.Reader
	if input != nil {
		raw, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint+query, body)
	if err != nil {
		return errors.New("Personal の接続先を確認してください．")
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var network net.Error
		if errors.As(err, &network) && network.Timeout() {
			return errors.New("Personal から時間内に応答がありませんでした．")
		}
		return errors.New("Personal に接続できませんでした．接続先 URL とネットワークを確認してください．")
	}
	defer response.Body.Close()

	switch response.StatusCode {
	case http.StatusOK, http.StatusCreated, http.StatusNoContent:
	case http.StatusUnauthorized, http.StatusForbidden:
		return errors.New("Personal が接続を拒否しました．個人 ID と個人キーを確認してください．")
	case http.StatusNotFound:
		return errMissing
	case http.StatusConflict:
		return errConflict
	case http.StatusBadRequest:
		return errors.New("Personal が入力を受け付けませんでした．ノートのタイトルと本文を確認してください．")
	default:
		return fmt.Errorf("Personal が HTTP %d を返しました．", response.StatusCode)
	}
	if output != nil {
		raw, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
		if err != nil || len(raw) == 2<<20 || json.Unmarshal(raw, output) != nil {
			return errors.New("Personal の応答を読み取れませんでした．")
		}
	} else if response.StatusCode != http.StatusNoContent {
		return errors.New("Personal が予期しない応答を返しました．")
	}
	return nil
}

type page struct {
	Docs []version `json:"docs"`
	Next string    `json:"next"`
}

func (c client) page(ctx context.Context, after string) (page, error) {
	query := ""
	if after != "" {
		query = "?after=" + url.QueryEscape(after)
	}
	var p page
	err := c.request(ctx, http.MethodGet, "", query, nil, &p)
	if err != nil {
		if errors.Is(err, errMissing) {
			return page{}, errors.New("Personal の同期 API が見つかりません．接続先 URL を確認してください．")
		}
		return page{}, err
	}
	if p.Docs == nil {
		return page{}, errors.New("Personal のノート一覧を読み取れませんでした．")
	}
	return p, nil
}

func (c client) list(ctx context.Context) (map[string]version, error) {
	docs := make(map[string]version)
	after := ""
	for {
		p, err := c.page(ctx, after)
		if err != nil {
			return nil, err
		}
		for _, doc := range p.Docs {
			if doc.ID <= after || !validVersion(doc.UpdatedAt) {
				return nil, errors.New("Personal のノート一覧を読み取れませんでした．")
			}
			docs[doc.ID] = doc
			after = doc.ID
		}
		if p.Next == "" {
			return docs, nil
		}
		if len(p.Docs) == 0 || p.Next != after {
			return nil, errors.New("Personal のノート一覧を読み取れませんでした．")
		}
	}
}

func validVersion(stamp string) bool {
	_, err := time.Parse("2006-01-02T15:04:05.000Z", stamp)
	return err == nil
}

func (c client) read(ctx context.Context, id string) (document, error) {
	var doc document
	err := c.request(ctx, http.MethodGet, id, "", nil, &doc)
	if err == nil && (doc.ID != id || !validVersion(doc.UpdatedAt) || doc.Title == "") {
		err = errors.New("Personal のノートを読み取れませんでした．")
	}
	return doc, err
}

func (c client) write(ctx context.Context, method, id string, n note, expected string) (version, error) {
	input := document{note: n, version: version{UpdatedAt: expected}}
	path := id
	if method == http.MethodPost {
		input.ID, path = id, ""
	}
	var saved version
	err := c.request(ctx, method, path, "", input, &saved)
	if err == nil && (saved.ID != id || !validVersion(saved.UpdatedAt) || saved.UpdatedAt == expected) {
		err = errors.New("Personal の保存結果を読み取れませんでした．")
	}
	return saved, err
}
