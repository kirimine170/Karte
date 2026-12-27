// Package personalsync connects a desktop workspace to Karte Personal.
package personalsync

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"karte/internal/canonical"
	"karte/internal/credentials"
)

type Status struct {
	Base       string  `json:"base"`
	Handle     string  `json:"handle,omitempty"`
	Connected  bool    `json:"connected"`
	KeySaved   bool    `json:"keySaved"`
	Persistent bool    `json:"persistent"`
	Last       *Result `json:"last,omitempty"`
	Error      string  `json:"error,omitempty"`
}

type Service struct {
	mu      sync.Mutex
	session map[string]connection
}

func credentialTarget(dir string) string {
	dir = filepath.Clean(dir)
	if runtime.GOOS == "windows" {
		dir = strings.ToLower(dir)
	}
	return "Karte.Personal." + canonical.Hash([]byte(dir))
}

func (s *Service) load(dir string) (connection, error) {
	target := credentialTarget(dir)
	if conn, ok := s.session[target]; ok || !credentials.Available {
		return conn, nil
	}
	raw, err := (credentials.Store{Target: target}).Load()
	if errors.Is(err, credentials.ErrMissing) {
		return connection{}, nil
	}
	if err != nil {
		return connection{}, errors.New("OS の資格情報ストアから個人キーを読み取れませんでした．")
	}
	var conn connection
	if json.Unmarshal(raw, &conn) != nil {
		return connection{}, errors.New("保存した Personal の接続設定を読み取れませんでした．")
	}
	return configure(conn.Base, conn.Handle, conn.Key, connection{})
}

func readStatus(dir string, conn connection) (Status, error) {
	out := Status{Base: conn.Base, Handle: conn.Handle, Connected: conn.Key != "", Persistent: credentials.Available}
	out.KeySaved = out.Connected && out.Persistent
	if !out.Connected {
		out.Base = DefaultBase
		return out, nil
	}
	root, err := openAccount(dir, conn, false)
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	defer root.Close()
	err = canonical.WithRootWriter(root, func(fs *canonical.Writer) error {
		data, err := loadState(fs)
		out.Last = data.Last
		return err
	})
	return out, err
}

func (s *Service) Status(dir string) (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.load(dir)
	if err != nil {
		return Status{}, err
	}
	out, err := readStatus(dir, conn)
	if err != nil {
		out.Error = err.Error()
	}
	return out, nil
}

func (s *Service) Test(ctx context.Context, dir, base, id, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.test(ctx, dir, base, id, key)
	return err
}

func (s *Service) test(ctx context.Context, dir, base, id, key string) (connection, error) {
	var saved connection
	if strings.TrimSpace(key) == "" {
		var err error
		saved, err = s.load(dir)
		if err != nil {
			return connection{}, err
		}
	}
	conn, err := configure(base, id, key, saved)
	if err != nil {
		return connection{}, err
	}
	_, err = newClient(conn).page(ctx, "")
	return conn, err
}

func (s *Service) Save(ctx context.Context, dir, base, id, key string) (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if dir == "" {
		return Status{}, errors.New("ワークスペースを開いてください．")
	}
	conn, err := s.test(ctx, dir, base, id, key)
	if err != nil {
		return Status{}, err
	}
	// Check the local folder and state before committing the connection.
	out, err := readStatus(dir, conn)
	if err != nil {
		return Status{}, err
	}
	target := credentialTarget(dir)
	if credentials.Available {
		raw, err := json.Marshal(conn)
		if err != nil {
			return Status{}, err
		}
		if err := (credentials.Store{Target: target}).Save(raw); err != nil {
			return Status{}, errors.New("OS の資格情報ストアに個人キーを保存できませんでした．")
		}
	} else {
		if s.session == nil {
			s.session = make(map[string]connection)
		}
		s.session[target] = conn
	}
	return out, nil
}

func (s *Service) Disconnect(dir string) (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	target := credentialTarget(dir)
	if credentials.Available {
		err := (credentials.Store{Target: target}).Remove()
		if err != nil && !errors.Is(err, credentials.ErrMissing) {
			return Status{}, errors.New("OS の資格情報ストアから個人キーを削除できませんでした．")
		}
	}
	delete(s.session, target)
	return readStatus(dir, connection{})
}

func (s *Service) Sync(ctx context.Context, dir string) (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.load(dir)
	if err != nil {
		return Status{}, err
	}
	if conn.Key == "" {
		return Status{}, errors.New("Personal の接続設定を保存してください．")
	}
	if err := synchronize(ctx, dir, newClient(conn)); err != nil {
		return Status{}, err
	}
	return readStatus(dir, conn)
}

func (s *Service) Folder(dir string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.load(dir)
	if err != nil {
		return "", err
	}
	if conn.Key == "" {
		return "", errors.New("Personal の接続設定を保存してください．")
	}
	root, err := openAccount(dir, conn, true)
	if err != nil {
		return "", err
	}
	defer root.Close()
	err = canonical.WithRootWriter(root, func(fs *canonical.Writer) error {
		data, err := loadState(fs)
		if err != nil {
			return err
		}
		w := workspace{root: root, fs: fs, data: data}
		_, err = w.files()
		return err
	})
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, accountPath(conn)), nil
}
