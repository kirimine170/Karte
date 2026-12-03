// Package googlesync connects Karte to a user's private Drive application data.
package googlesync

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	authURL     = "https://accounts.google.com/o/oauth2/v2/auth"
	tokenURL    = "https://oauth2.googleapis.com/token"
	userInfoURL = "https://openidconnect.googleapis.com/v1/userinfo"
	driveScope  = "https://www.googleapis.com/auth/drive.appdata"
)

var ErrSignedOut = errors.New("Googleアカウントにログインしてください")
var errClientConfigPending = errors.New("保存したGoogleの設定を確認してください")
var errMissingCredential = errors.New("Google credential is absent")

type Config struct {
	ClientID     string
	ClientSecret string
}

type Status struct {
	Connected           bool            `json:"connected"`
	Email               string          `json:"email,omitempty"`
	Configured          bool            `json:"configured"`
	ClientSaved         bool            `json:"clientSaved"`
	ClientStorage       bool            `json:"clientStorage"`
	ShowGuide           bool            `json:"showGuide"`
	ClientConfigPending bool            `json:"clientConfigPending,omitempty"`
	KeychainDenied      bool            `json:"keychainDenied,omitempty"`
	AccountError        string          `json:"accountError,omitempty"`
	AutoSync            *AutoSyncResult `json:"autoSync,omitempty"`
}

type credential struct {
	Scope        string    `json:"scope,omitempty"`
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token"`
	ExpiresAt    time.Time `json:"expires_at"`
	ClientID     string    `json:"client_id"`
	Subject      string    `json:"subject"`
	Email        string    `json:"email"`
}

type credentialStore interface {
	load() ([]byte, error)
	save([]byte) error
	remove() error
}

type Session struct {
	mu                    sync.Mutex
	signInMu              sync.Mutex
	config                Config
	clientSaved           bool
	clientStore           credentialStore
	clientCache           credentialCache
	tokenCache            credentialCache
	deferClientLoad       bool
	clientStorage         bool
	store                 credentialStore
	client                *http.Client
	authorizationEndpoint string
	tokenEndpoint         string
	profileEndpoint       string
}

func NewSession(config Config) *Session {
	return &Session{
		config: config, store: osCredentialStore{key: "Karte.GoogleDrive"},
		client: &http.Client{
			Timeout:       25 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		authorizationEndpoint: authURL, tokenEndpoint: tokenURL, profileEndpoint: userInfoURL,
	}
}

// read is called with Session.mu held.
func (s *Session) read() (credential, error) {
	raw, err := s.tokenCache.load(s.store)
	if errors.Is(err, ErrKeychainDenied) {
		return credential{}, err
	}
	if errors.Is(s.clientCache.err, ErrKeychainDenied) {
		return credential{}, s.clientCache.err
	}
	var value credential
	valid := err == nil && json.Unmarshal(raw, &value) == nil &&
		value.AccessToken != "" && value.RefreshToken != "" && value.Subject != ""
	// A custom client may be needed for an existing token or a build without defaults.
	if !s.config.ready() || (valid && value.ClientID != s.config.ClientID) {
		if s.deferClientLoad && s.clientStore != nil && !s.clientCache.loaded {
			return credential{}, errClientConfigPending
		}
		if err := s.loadClientConfig(); err != nil {
			return credential{}, err
		}
	}
	if errors.Is(err, errMissingCredential) || errors.Is(err, errOSCredentialUnavailable) {
		return credential{}, ErrSignedOut
	}
	if err != nil {
		return credential{}, fmt.Errorf("OSのGoogle認証情報を読み込めません")
	}
	if !valid || value.ClientID != s.config.ClientID {
		return credential{}, fmt.Errorf("Google認証情報を確認できません。再ログインしてください")
	}
	return value, nil
}

func (s *Session) save(value credential) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("Google認証情報を変換できません")
	}
	if err := s.tokenCache.save(s.store, raw); err != nil {
		if errors.Is(err, ErrKeychainDenied) {
			return err
		}
		return fmt.Errorf("Google認証情報をOSの保管場所に保存できません")
	}
	return nil
}

func (s *Session) Status() (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.accountStatus(), nil
}

func (s *Session) ClientConfigStatus() (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	status := s.accountStatus()
	if !status.KeychainDenied {
		_ = s.loadClientConfig()
		status = s.accountStatus()
	}
	return status, nil
}

func (s *Session) RetryKeychain() (Status, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errors.Is(s.tokenCache.err, ErrKeychainDenied) {
		s.tokenCache = credentialCache{}
		// The retry only reads the denied item. If a second item is needed,
		// let the user open it separately.
		s.deferClientLoad = true
	} else if errors.Is(s.clientCache.err, ErrKeychainDenied) || s.deferClientLoad {
		s.deferClientLoad = false
		s.clientCache = credentialCache{}
		_ = s.loadClientConfig()
	}
	status := s.accountStatus()
	s.deferClientLoad = status.ClientConfigPending
	return status, nil
}

func (s *Session) accountStatus() Status {
	value, err := s.read()
	status := s.status()
	if errors.Is(err, ErrKeychainDenied) {
		status.KeychainDenied = true
		status.AccountError = ErrKeychainDenied.Error() + "．もう一度試すと，確認の窓が1回出ます．「Always Allow」を選ぶと，再確認が減ります．"
		return status
	}
	if errors.Is(err, errClientConfigPending) {
		status.ClientConfigPending = true
		status.AccountError = err.Error() + "．"
		return status
	}
	if errors.Is(err, ErrSignedOut) {
		return status
	}
	if err != nil {
		status.AccountError = err.Error()
		return status
	}
	status.Connected, status.Email = true, value.Email
	return status
}

func (s *Session) status() Status {
	return Status{Configured: s.config.ready(), ClientSaved: s.clientSaved, ClientStorage: s.clientStorage}
}

func (s *Session) SignOut() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.tokenCache.remove(s.store); err != nil {
		if errors.Is(err, ErrKeychainDenied) {
			return err
		}
		return fmt.Errorf("OSのGoogle認証情報を削除できません")
	}
	return nil
}

func (s *Session) SignIn(ctx context.Context, openBrowser func(string)) (Status, error) {
	return s.signIn(ctx, openBrowser, false)
}

func (s *Session) GrantFolderAccess(ctx context.Context, openBrowser func(string)) error {
	_, err := s.signIn(ctx, openBrowser, true)
	return err
}

func (s *Session) signIn(ctx context.Context, openBrowser func(string), incremental bool) (Status, error) {
	if !s.signInMu.TryLock() {
		return Status{}, errors.New("Googleログインを開始しています．ブラウザーを確認してください．")
	}
	defer s.signInMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	previous, err := s.read()
	if errors.Is(err, ErrKeychainDenied) || (incremental && err != nil) {
		return s.accountStatus(), err
	}
	if err := s.loadClientConfig(); err != nil {
		return s.accountStatus(), err
	}
	if !s.config.ready() {
		return s.status(), ErrClientSetup
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	state, err := randomString()
	if err != nil {
		return Status{}, err
	}
	verifier, err := randomString()
	if err != nil {
		return Status{}, err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return Status{}, fmt.Errorf("Googleログインのローカル受信を開始できません")
	}
	defer listener.Close()
	redirect := "http://" + listener.Addr().String() + "/oauth/callback"
	callback := make(chan string, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /oauth/callback", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		query := r.URL.Query()
		if subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(state)) != 1 {
			http.Error(w, "Invalid OAuth state", http.StatusBadRequest)
			return
		}
		_, _ = io.WriteString(w, "Return to Karte to finish Google sign-in.")
		select {
		case callback <- query.Get("code"):
		default:
		}
	})
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 16 << 10}
	defer server.Close()
	go func() { _ = server.Serve(listener) }()
	challenge := sha256.Sum256([]byte(verifier))
	params := url.Values{
		"response_type": {"code"}, "client_id": {s.config.ClientID},
		"redirect_uri": {redirect}, "scope": {"openid email " + driveScope},
		"state": {state}, "code_challenge_method": {"S256"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])},
		"access_type":    {"offline"}, "prompt": {"consent select_account"},
	}
	if incremental {
		params.Set("include_granted_scopes", "true")
		params.Set("scope", params.Get("scope")+" "+folderScope)
	}
	openBrowser(s.authorizationEndpoint + "?" + params.Encode())

	var code string
	select {
	case code = <-callback:
	case <-ctx.Done():
	}
	if code == "" {
		return Status{}, fmt.Errorf("Googleログインを完了できませんでした")
	}
	value, err := s.exchange(ctx, url.Values{
		"grant_type": {"authorization_code"}, "code": {code},
		"redirect_uri": {redirect}, "code_verifier": {verifier},
	})
	if err != nil {
		return Status{}, fmt.Errorf("Googleのオフラインアクセスを許可できませんでした")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, s.profileEndpoint, nil)
	if err != nil {
		return Status{}, fmt.Errorf("Googleアカウントを確認できません")
	}
	request.Header.Set("Authorization", "Bearer "+value.AccessToken)
	var profile struct {
		Subject string `json:"sub"`
		Email   string `json:"email"`
	}
	if err := s.getJSON(request, &profile); err != nil || profile.Subject == "" {
		return Status{}, fmt.Errorf("Googleアカウントを確認できません")
	}
	if incremental {
		if profile.Subject != previous.Subject || value.ClientID != previous.ClientID {
			return Status{}, errors.New("ログイン済みのGoogleアカウントを選んでください")
		}
		if !hasScope(value.Scope, folderScope) {
			return Status{}, ErrFolderScope
		}
		if value.RefreshToken == "" {
			value.RefreshToken = previous.RefreshToken
		}
	}
	if value.RefreshToken == "" {
		return Status{}, fmt.Errorf("Googleのオフラインアクセスを許可できませんでした")
	}
	value.Subject, value.Email = profile.Subject, profile.Email
	if err := s.save(value); err != nil {
		return Status{}, err
	}
	status := s.status()
	status.Connected, status.Email = true, value.Email
	return status, nil
}

func (s *Session) authorization(ctx context.Context) (credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, err := s.read()
	if err != nil || time.Until(value.ExpiresAt) > time.Minute {
		return value, err
	}
	fresh, err := s.exchange(ctx, url.Values{
		"grant_type": {"refresh_token"}, "refresh_token": {value.RefreshToken},
	})
	if err != nil {
		return credential{}, err
	}
	fresh.Subject, fresh.Email = value.Subject, value.Email
	if fresh.Scope == "" {
		fresh.Scope = value.Scope
	}
	if fresh.RefreshToken == "" {
		fresh.RefreshToken = value.RefreshToken
	}
	if err := s.save(fresh); err != nil {
		return credential{}, err
	}
	return fresh, nil
}

func (s *Session) exchange(ctx context.Context, params url.Values) (credential, error) {
	params.Set("client_id", s.config.ClientID)
	params.Set("client_secret", s.config.ClientSecret)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, s.tokenEndpoint, strings.NewReader(params.Encode()))
	if err != nil {
		return credential{}, fmt.Errorf("Google認証リクエストを作成できません")
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var response struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		Scope        string `json:"scope"`
	}
	if err := s.getJSON(request, &response); err != nil || response.AccessToken == "" || response.ExpiresIn <= 0 {
		return credential{}, fmt.Errorf("Google認証を更新できません")
	}
	if response.Scope != "" && !hasScope(response.Scope, driveScope) {
		return credential{}, fmt.Errorf("Google Driveの同期権限が許可されていません")
	}
	return credential{
		AccessToken: response.AccessToken, RefreshToken: response.RefreshToken, Scope: response.Scope,
		ClientID: s.config.ClientID, ExpiresAt: time.Now().Add(time.Duration(response.ExpiresIn) * time.Second),
	}, nil
}

func (s *Session) getJSON(request *http.Request, target any) error {
	response, err := s.client.Do(request)
	if err != nil {
		return fmt.Errorf("Googleに接続できません")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("Googleからエラー応答を受け取りました")
	}
	return json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(target)
}

func randomString() (string, error) {
	var data [32]byte
	if _, err := rand.Read(data[:]); err != nil {
		return "", fmt.Errorf("Googleログインの初期化に失敗しました")
	}
	return base64.RawURLEncoding.EncodeToString(data[:]), nil
}

type osCredentialStore struct {
	key string
}
