package googlesync

import "errors"

// CredentialStore accesses a named entry in the OS credential store.
type CredentialStore struct {
	store osCredentialStore
}

func NewCredentialStore(key string) CredentialStore {
	return CredentialStore{store: osCredentialStore{key: key}}
}

func (s CredentialStore) Load() ([]byte, error)  { return s.store.load() }
func (s CredentialStore) Save(data []byte) error { return s.store.save(data) }
func (s CredentialStore) Remove() error {
	err := s.store.remove()
	if errors.Is(err, errMissingCredential) {
		return nil
	}
	return err
}
