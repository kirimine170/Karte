package desktopupdate

import "golang.org/x/sys/windows"

func userDownloads() string {
	dir, _ := windows.KnownFolderPath(windows.FOLDERID_Downloads, 0)
	return dir
}
