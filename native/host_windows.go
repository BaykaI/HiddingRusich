// Pin selected project files while the desktop requests permission to open them.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func pin(name string, directory bool) (syscall.Handle, error) {
	ptr, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return 0, err
	}
	share := uint32(syscall.FILE_SHARE_READ)
	if directory {
		share |= syscall.FILE_SHARE_WRITE
	}
	// Read data/list access participates in mandatory sharing checks on Windows.
	// Attribute-only handles cannot exclude concurrent replacement of the target.
	h, err := syscall.CreateFile(ptr, 0x81, share, nil, syscall.OPEN_EXISTING,
		syscall.FILE_FLAG_OPEN_REPARSE_POINT|syscall.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return 0, err
	}
	var info syscall.ByHandleFileInformation
	err = syscall.GetFileInformationByHandle(h, &info)
	if err == nil && (info.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 ||
		directory != (info.FileAttributes&syscall.FILE_ATTRIBUTE_DIRECTORY != 0) || (!directory && info.NumberOfLinks != 1)) {
		err = errors.New("A project path cannot contain links or special files")
	}
	if err != nil {
		syscall.CloseHandle(h)
		return 0, err
	}
	return h, nil
}
func holdDocument(folder, rel string) error {
	if !filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 || !validProjectPath(rel) {
		return errors.New("Invalid document path")
	}
	target := filepath.Join(folder, rel)
	return withPinned(target, false, func() error {
		fmt.Println("ready")
		// Electron owns the confirmation and the call to shell.openPath. Keep
		// every handle until the shell has returned or Electron has exited.
		_, err := bufio.NewReader(os.Stdin).ReadString('\n')
		return err
	})
}
func withPinned(target string, directory bool, work func() error) error {
	// Pin every component against rename/reparse substitution across the confirmation.
	cur := filepath.VolumeName(target) + `\`
	parts := strings.Split(strings.TrimPrefix(target, cur), `\`)
	for i, p := range parts {
		cur = filepath.Join(cur, p)
		h, err := pin(cur, directory || i < len(parts)-1)
		if err != nil {
			return err
		}
		defer syscall.CloseHandle(h)
	}
	return work()
}
func launch(folder, rel, exe string) error {
	if !filepath.IsLocal(rel) || strings.ContainsAny(rel, ":\r\n") || !strings.EqualFold(filepath.Ext(rel), ".cst") ||
		!filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 ||
		!strings.EqualFold(filepath.Base(exe), "CST DESIGN ENVIRONMENT.exe") {
		return errors.New("Invalid project file or CST application")
	}
	target := filepath.Join(folder, rel)
	return withPinned(target, false, func() error {
		fmt.Println("ready")
		decision, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil || decision != "allow\n" {
			return nil
		}
		child := exec.Command(exe, target)
		child.Dir = filepath.Dir(exe)
		if err = child.Start(); err != nil {
			return err
		}
		return child.Process.Release()
	})
}
func main() {
	var err error
	switch {
	case len(os.Args) == 4 && os.Args[1] == "hold-document":
		err = holdDocument(os.Args[2], os.Args[3])
	case len(os.Args) == 5 && os.Args[1] == "create-text":
		var size int
		if size, err = strconv.Atoi(os.Args[4]); err == nil {
			err = createText(os.Args[2], os.Args[3], size)
		}
	case len(os.Args) == 4 && os.Args[1] == "preview":
		err = previewAsset(os.Args[2], os.Args[3])
	case len(os.Args) == 5 && os.Args[1] == "create":
		err = createEntry(os.Args[2], os.Args[3], os.Args[4])
	case len(os.Args) == 5 && os.Args[1] == "stage":
		err = stage(os.Args[2], os.Args[3], os.Args[4])
	case len(os.Args) == 5 && os.Args[1] == "save":
		err = save(os.Args[2], os.Args[3], os.Args[4])
	case len(os.Args) == 5 && os.Args[1] == "cst":
		err = launch(os.Args[2], os.Args[3], os.Args[4])
	default:
		err = errors.New("Invalid operation")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
