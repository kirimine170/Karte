//go:build !windows && (!darwin || !cgo)

package credentials

const Available = false

func (s Store) Load() ([]byte, error) { return nil, ErrUnavailable }
func (s Store) Save([]byte) error     { return ErrUnavailable }
func (s Store) Remove() error         { return ErrUnavailable }
