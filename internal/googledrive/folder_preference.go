package googledrive

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
)

func syncAccountID(account Account) string {
	if account.PermissionID != "" {
		return account.PermissionID
	}
	return strings.ToLower(account.Email)
}

func savedFolderSync(dataDir string) (*FolderSync, error) {
	root, err := os.OpenRoot(dataDir)
	if err != nil {
		return nil, err
	}
	folder := &FolderSync{root: root}
	data, err := root.ReadFile(folderSyncStatePath)
	if err == nil {
		err = json.Unmarshal(data, &folder.state)
	}
	if err != nil {
		root.Close()
		return nil, err
	}
	return folder, nil
}

func ResumeFolderID(dataDir string, account Account) (string, error) {
	folder, err := savedFolderSync(dataDir)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	defer folder.Close()
	if folder.state.Resume && folder.state.Account == syncAccountID(account) {
		return folder.state.Folder, nil
	}
	return "", nil
}

// ClearFolderResume keeps the transfer history so a manual restart can reuse it.
func ClearFolderResume(dataDir string) error {
	folder, err := savedFolderSync(dataDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer folder.Close()
	return folder.SetResume(false)
}

func (s *FolderSync) SetResume(enabled bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.Resume == enabled {
		return nil
	}
	s.state.Resume = enabled
	if err := s.saveState(); err != nil {
		s.state.Resume = !enabled
		return err
	}
	return nil
}
