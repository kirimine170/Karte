//go:build !windows && (!darwin || !cgo)

package googlesync

const credentialStorageAvailable = false

func (s osCredentialStore) load() ([]byte, error) { return nil, errOSCredentialUnavailable }
func (s osCredentialStore) save([]byte) error     { return errOSCredentialUnavailable }
func (s osCredentialStore) remove() error         { return errOSCredentialUnavailable }
