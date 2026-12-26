package googlesync

import (
	"bytes"
	"errors"

	"karte/internal/credentials"
)

var ErrKeychainDenied = credentials.ErrDenied

// Session.mu protects the cache and serializes access to the store.
type credentialCache struct {
	loaded bool
	raw    []byte
	err    error
}

func (c *credentialCache) load(store credentialStore) ([]byte, error) {
	if !c.loaded {
		c.raw, c.err = store.load()
		c.loaded = true
	}
	return c.raw, c.err
}

func (c *credentialCache) save(store credentialStore, raw []byte) error {
	// Do not load first. A write after sign-in should not trigger another prompt.
	if c.loaded {
		if errors.Is(c.err, ErrKeychainDenied) {
			return c.err
		}
		if c.err == nil && bytes.Equal(c.raw, raw) {
			return nil
		}
	}
	if err := store.save(raw); err != nil {
		if errors.Is(err, ErrKeychainDenied) {
			*c = credentialCache{loaded: true, err: err}
		}
		return err
	}
	*c = credentialCache{loaded: true, raw: raw}
	return nil
}

func (c *credentialCache) remove(store credentialStore) error {
	if errors.Is(c.err, ErrKeychainDenied) {
		return c.err
	}
	if err := store.remove(); err != nil && !errors.Is(err, errMissingCredential) {
		if errors.Is(err, ErrKeychainDenied) {
			*c = credentialCache{loaded: true, err: err}
		}
		return err
	}
	*c = credentialCache{loaded: true, err: errMissingCredential}
	return nil
}

const credentialStorageAvailable = credentials.Available

type osCredentialStore struct {
	key string
}

func (s osCredentialStore) load() ([]byte, error) {
	return (credentials.Store{Target: s.key}).Load()
}

func (s osCredentialStore) save(raw []byte) error {
	return (credentials.Store{Target: s.key}).Save(raw)
}

func (s osCredentialStore) remove() error {
	return (credentials.Store{Target: s.key}).Remove()
}

var errMissingCredential = credentials.ErrMissing
var errOSCredentialUnavailable = credentials.ErrUnavailable
