package network

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// Payload retains every checked directory and file until Close. CorePath is
// usable only while those handles remain open.
type Payload struct {
	CorePath string
	files    []*os.File
}

// Close releases every retained handle, including when an earlier close fails.
func (p *Payload) Close() error {
	var failures []error
	for index := len(p.files) - 1; index >= 0; index-- {
		if err := p.files[index].Close(); err != nil {
			failures = append(failures, err)
		}
	}
	p.files = nil
	return errors.Join(failures...)
}

func localPath(path string) (string, error) {
	path = strings.TrimPrefix(path, `\\?\`)
	volume := filepath.VolumeName(path)
	if len(volume) != 2 || volume[1] != ':' || !(volume[0] >= 'A' && volume[0] <= 'Z' || volume[0] >= 'a' && volume[0] <= 'z') || len(path) < 3 || path[2] != '\\' || !filepath.IsAbs(path) {
		return "", errors.New("payload path is not a local drive absolute path")
	}
	return filepath.Clean(path), nil
}

func finalPath(handle windows.Handle) (string, error) {
	buffer := make([]uint16, 260)
	for {
		// Zero selects a normalized filename with the DOS volume name.
		length, err := windows.GetFinalPathNameByHandle(handle, &buffer[0], uint32(len(buffer)), 0)
		if err != nil {
			return "", fmt.Errorf("read payload final path: %w", err)
		}
		if length >= uint32(len(buffer)) {
			buffer = make([]uint16, int(length)+1)
			continue
		}
		return localPath(windows.UTF16ToString(buffer[:length]))
	}
}

func (p *Payload) open(path string, directory, product, volumeRoot bool) (*os.File, error) {
	access := uint32(windows.GENERIC_READ)
	share := uint32(windows.FILE_SHARE_READ)
	if directory {
		access = windows.FILE_READ_ATTRIBUTES | windows.READ_CONTROL
		share |= windows.FILE_SHARE_WRITE
		if product {
			access |= windows.FILE_LIST_DIRECTORY
		}
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, errors.New("invalid payload object path")
	}
	handle, err := windows.CreateFile(name, access, share, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return nil, fmt.Errorf("open payload object: %w", err)
	}
	file := os.NewFile(uintptr(handle), path)
	p.files = append(p.files, file)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return nil, fmt.Errorf("read payload object attributes: %w", err)
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return nil, errors.New("payload object is a reparse point")
	}
	if (info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != directory {
		return nil, errors.New("payload object has an unexpected type")
	}
	kind, err := windows.GetFileType(handle)
	if err != nil || kind != windows.FILE_TYPE_DISK {
		return nil, errors.New("payload object is not a disk object")
	}
	if !directory && info.NumberOfLinks != 1 {
		return nil, errors.New("payload file has multiple or missing links")
	}
	resolved, err := finalPath(handle)
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(resolved, path) {
		return nil, errors.New("payload object final path differs from fixed path")
	}
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return nil, fmt.Errorf("read payload security descriptor: %w", err)
	}
	if err := checkDescriptor(sd, product, volumeRoot); err != nil {
		return nil, err
	}
	return file, nil
}

// OpenInstalled checks the fixed machine installation without modifying it.
// The caller must retain the returned Payload throughout subsequent use.
func OpenInstalled() (_ *Payload, err error) {
	payload := &Payload{}
	defer func() {
		if err != nil {
			err = errors.Join(err, payload.Close())
		}
	}()
	programFiles, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFilesX64, 0)
	if err != nil {
		return nil, fmt.Errorf("locate machine payload directory: %w", err)
	}
	programFiles, err = localPath(programFiles)
	if err != nil {
		return nil, err
	}
	target := filepath.Join(programFiles, "Open Remote Network")
	current := filepath.VolumeName(target) + `\`
	if _, err := payload.open(current, true, false, true); err != nil {
		return nil, err
	}
	var directory *os.File
	for _, component := range strings.Split(target[len(current):], `\`) {
		current = filepath.Join(current, component)
		directory, err = payload.open(current, true, current == target, false)
		if err != nil {
			return nil, err
		}
	}
	names, err := directory.Readdirnames(-1)
	if err != nil {
		return nil, fmt.Errorf("enumerate payload directory: %w", err)
	}
	files := make(map[string]*os.File, len(names))
	for _, name := range names {
		if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `\/:`) {
			return nil, errors.New("payload directory contains an invalid child name")
		}
		keyBytes := []byte(name)
		for index, character := range keyBytes {
			if character >= 'A' && character <= 'Z' {
				keyBytes[index] = character + ('a' - 'A')
			}
		}
		key := string(keyBytes)
		if _, duplicate := files[key]; duplicate {
			return nil, errors.New("payload directory contains ambiguous child names")
		}
		file, err := payload.open(filepath.Join(target, name), false, true, false)
		if err != nil {
			return nil, err
		}
		files[key] = file
	}
	for _, name := range payloadNames {
		if files[name] == nil {
			return nil, errors.New("required payload file is missing")
		}
	}
	data, err := io.ReadAll(io.LimitReader(files["build.json"], manifestLimit+1))
	if err != nil {
		return nil, fmt.Errorf("read payload build manifest: %w", err)
	}
	manifest, err := parseManifest(data)
	if err != nil {
		return nil, err
	}
	for _, name := range payloadNames[:3] {
		digest := sha256.New()
		if _, err := io.Copy(digest, files[name]); err != nil {
			return nil, fmt.Errorf("hash payload file: %w", err)
		}
		if hex.EncodeToString(digest.Sum(nil)) != manifest.Files[name] {
			return nil, errors.New("payload file digest differs from build manifest")
		}
	}
	payload.CorePath = files["easytier-core.exe"].Name()
	return payload, nil
}
