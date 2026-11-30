package ephyoutbox

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func producerTestDir(t *testing.T) string {
	t.Helper()
	check := func(dir string) error {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return err
		}
		defer root.Close()
		return validateProducerMountAliases(root)
	}

	dir := t.TempDir()
	tempErr := check(dir)
	if tempErr == nil {
		return dir
	}

	shm, shmErr := os.MkdirTemp("/dev/shm", "karte-producer-")
	if shmErr == nil {
		t.Cleanup(func() {
			if err := os.RemoveAll(shm); err != nil {
				t.Error(err)
			}
		})
		shmErr = check(shm)
		if shmErr == nil {
			return shm
		}
	}

	if err := unix.Mount("tmpfs", dir, "tmpfs", unix.MS_NODEV|unix.MS_NOSUID, "mode=0700"); err != nil {
		if errors.Is(err, unix.EPERM) || errors.Is(err, unix.EACCES) || errors.Is(err, unix.ENODEV) || errors.Is(err, unix.ENOSYS) {
			t.Skipf("no usable producer test mount (temporary directory: %v, /dev/shm: %v, mounting tmpfs: %v)", tempErr, shmErr, err)
		}
		t.Fatalf("mount producer test tmpfs: %v", err)
	}
	t.Cleanup(func() {
		if err := unix.Unmount(dir, 0); err != nil {
			t.Errorf("unmount producer test tmpfs: %v", err)
		}
	})

	// Return a child so tests can rename their working directory.
	work := filepath.Join(dir, "work")
	if err := os.Mkdir(work, 0700); err != nil {
		t.Fatal(err)
	}
	if err := check(work); err != nil {
		t.Fatalf("new producer test tmpfs failed mount validation: %v", err)
	}
	return work
}

func TestProducerTestDirPassesMountValidation(t *testing.T) {
	root, err := os.OpenRoot(producerTestDir(t))
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := validateProducerMountAliases(root); err != nil {
		t.Fatal(err)
	}
}
