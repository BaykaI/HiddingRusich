package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf8"
	"unsafe"
)

func validProjectPath(rel string) bool {
	if !filepath.IsLocal(rel) || strings.ContainsAny(rel, ":/") {
		return false
	}
	for _, part := range strings.Split(rel, "\\") {
		if part == "" || part == "." || strings.TrimRight(part, ". ") != part ||
			strings.ContainsAny(part, "<>\"|?*") {
			return false
		}
		for _, c := range part {
			if c < 32 {
				return false
			}
		}
	}
	return true
}
func previewAsset(folder, rel string) error {
	if !filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 || !validProjectPath(rel) {
		return errors.New("Invalid preview path")
	}
	source := filepath.Join(folder, rel)
	return withPinned(source, false, func() error {
		in, err := os.Open(source)
		if err != nil {
			return err
		}
		defer in.Close()
		info, err := in.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() > 20<<20 {
			return errors.New("Invalid preview asset")
		}
		_, err = io.CopyN(os.Stdout, in, info.Size())
		return err
	})
}

func createEntry(folder, rel, kind string) error {
	if !filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 || !validProjectPath(rel) || (kind != "file" && kind != "folder") {
		return errors.New("Invalid project entry")
	}
	target := filepath.Join(folder, rel)
	return withPinned(filepath.Dir(target), true, func() error {
		if kind == "folder" {
			return os.Mkdir(target, 0700)
		}
		file, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		return file.Close()
	})
}

func createText(folder, rel string, size int) error {
	if !filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 || !validProjectPath(rel) || size < 0 || size > 1<<20 {
		return errors.New("Invalid project text file")
	}
	data, err := io.ReadAll(io.LimitReader(os.Stdin, int64(size)+1))
	if err != nil || len(data) != size || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return errors.New("Invalid or incomplete UTF-8 content")
	}
	target := filepath.Join(folder, rel)
	parent := filepath.Dir(target)
	return withPinned(parent, true, func() error {
		return stageAndPublish(parent, bytes.NewReader(data), func(h syscall.Handle, _ string) error {
			return publish(h, target)
		})
	})
}

func stage(folder, rel, dest string) error {
	if !filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 || !validProjectPath(rel) {
		return errors.New("Invalid project path")
	}
	source := filepath.Join(folder, rel)
	return withPinned(source, false, func() error {
		in, err := os.Open(source)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = io.Copy(out, in)
		closing := out.Close()
		if err != nil {
			return err
		}
		return closing
	})
}

var setFileInfo = syscall.NewLazyDLL("kernel32.dll").NewProc("SetFileInformationByHandle")

// Rename the exact open file. ReplaceIfExists stays zero, including on retries.
func publish(h syscall.Handle, dest string) error {
	name, err := syscall.UTF16FromString(dest)
	if err != nil {
		return err
	}
	var layout struct {
		Replace uint32
		Root    uintptr
		Length  uint32
		Name    uint16
	}
	length := (len(name) - 1) * 2
	buf := make([]byte, int(unsafe.Offsetof(layout.Name))+length+2)
	*(*uint32)(unsafe.Pointer(&buf[unsafe.Offsetof(layout.Length)])) = uint32(length)
	copy(unsafe.Slice((*uint16)(unsafe.Pointer(&buf[unsafe.Offsetof(layout.Name)])), len(name)), name)
	ok, _, e := setFileInfo.Call(uintptr(h), 3, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if ok == 0 {
		return e
	}
	return nil
}
func markInternet(name string) error {
	ptr, err := syscall.UTF16PtrFromString(name + ":Zone.Identifier")
	if err != nil {
		return err
	}
	h, err := syscall.CreateFile(ptr, syscall.GENERIC_WRITE, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil, syscall.CREATE_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return err
	}
	file := os.NewFile(uintptr(h), name)
	defer file.Close()
	_, err = file.WriteString("[ZoneTransfer]\r\nZoneId=3\r\n")
	return err
}

// Publish only complete files. A failed transfer or a name collision discards
// the same temporary handle, without deleting anything by an untrusted name.
func stageAndPublish(folder string, source io.Reader, commit func(syscall.Handle, string) error) error {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return err
	}
	temp := filepath.Join(folder, fmt.Sprintf(".rusich-%x.part", random))
	ptr, err := syscall.UTF16PtrFromString(temp)
	if err != nil {
		return err
	}
	h, err := syscall.CreateFile(ptr, syscall.GENERIC_WRITE|0x10000, syscall.FILE_SHARE_READ, nil, syscall.CREATE_NEW, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return err
	}
	file := os.NewFile(uintptr(h), temp)
	published := false
	defer func() {
		if !published {
			flag := byte(1)
			setFileInfo.Call(uintptr(h), 4, uintptr(unsafe.Pointer(&flag)), 1)
		}
		file.Close()
	}()
	if _, err = io.Copy(file, source); err != nil {
		return err
	}
	if err = commit(h, temp); err != nil {
		return err
	}
	published = true
	return nil
}

func save(folder, name, src string) error {
	if !filepath.IsAbs(folder) || len(filepath.VolumeName(folder)) != 2 || !validProjectPath(name) || name != filepath.Base(name) {
		return errors.New("Invalid download name")
	}
	return withPinned(folder, true, func() error {
		in, err := os.Open(src)
		if err != nil {
			return err
		}
		defer in.Close()
		return stageAndPublish(folder, in, func(h syscall.Handle, temp string) error {
			// Keep downloaded content marked as Internet-origin on NTFS.
			if err = markInternet(temp); err != nil {
				if !errors.Is(err, syscall.Errno(1)) && !errors.Is(err, syscall.Errno(123)) && !errors.Is(err, syscall.Errno(50)) {
					return err
				}
			}
			fmt.Println("ready")
			line, err := bufio.NewReader(os.Stdin).ReadString('\n')
			if err != nil || line != "commit\n" {
				return errors.New("Download cancelled")
			}
			ext := filepath.Ext(name)
			for n := 0; ; n++ {
				candidate := name
				if n > 0 {
					candidate = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), n, ext)
				}
				dest := filepath.Join(folder, candidate)
				if _, statErr := os.Lstat(dest); statErr == nil {
					continue
				}
				err = publish(h, dest)
				if errors.Is(err, syscall.ERROR_ALREADY_EXISTS) || errors.Is(err, syscall.ERROR_FILE_EXISTS) {
					continue
				}
				if err != nil {
					return err
				}
				fmt.Println(candidate)
				return nil
			}
		})
	})
}
