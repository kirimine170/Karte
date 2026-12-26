// Package credentials stores secrets in the operating system's credential store.
package credentials

import "errors"

var (
	ErrDenied      = errors.New("キーチェーンへのアクセスが許可されませんでした")
	ErrMissing     = errors.New("credential is absent")
	ErrUnavailable = errors.New("OS credential storage is unavailable")
)

type Store struct {
	Target string
}
