package googlesync

import (
	"context"
	"errors"
	"slices"
	"strings"

	"karte/internal/foldersync"
)

const folderScope = "https://www.googleapis.com/auth/drive"

var ErrFolderScope = errors.New("共有フォルダを同期するにはGoogle Driveへのアクセスを許可してください")

func hasScope(scopes, scope string) bool {
	return slices.Contains(strings.Fields(scopes), scope)
}

func (s *Session) FolderAccess(ctx context.Context) (*foldersync.Drive, string, error) {
	value, err := s.authorization(ctx)
	if err != nil {
		return nil, "", err
	}
	if !hasScope(value.Scope, folderScope) {
		return nil, "", ErrFolderScope
	}
	return foldersync.NewDrive(s.client, value.AccessToken, driveFilesURL, driveUploadURL), accountHash(value), nil
}
