//go:build !linux

package ephyoutbox

import "testing"

func producerTestDir(t *testing.T) string {
	t.Helper()
	return t.TempDir()
}
