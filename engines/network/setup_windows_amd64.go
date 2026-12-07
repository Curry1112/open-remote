//go:build network_setup

package network

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

//go:embed setup-payload/*
var setupPayload embed.FS

var errSetupAdministrator = errors.New("network setup requires an elevated administrator")

type setupObject struct {
	path     string
	identity *windows.ByHandleFileInformation
}

func setupAdministrator() (err error) {
	defer func() {
		if err != nil {
			err = errors.Join(errSetupAdministrator, err)
		}
	}()
	administrators, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return fmt.Errorf("identify setup administrator group: %w", err)
	}
	member, err := windows.Token(0).IsMember(administrators)
	if err != nil {
		return fmt.Errorf("check effective setup administrator membership: %w", err)
	}
	if !member {
		return errors.New("effective setup identity is not an administrator")
	}
	var token windows.Token
	err = windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &token)
	if errors.Is(err, windows.ERROR_NO_TOKEN) {
		err = windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token)
	}
	if err != nil {
		return fmt.Errorf("open effective setup token: %w", err)
	}
	defer func() { err = errors.Join(err, token.Close()) }()
	var elevated, length uint32
	if err := windows.GetTokenInformation(token, windows.TokenElevation, (*byte)(unsafe.Pointer(&elevated)), uint32(unsafe.Sizeof(elevated)), &length); err != nil {
		return fmt.Errorf("query effective setup elevation: %w", err)
	}
	if length != uint32(unsafe.Sizeof(elevated)) || elevated == 0 {
		return errors.New("effective setup token is not proven elevated")
	}
	return nil
}

func embeddedSetup() (map[string][]byte, setupInventory, error) {
	invalid := errors.New("invalid embedded setup payload")
	entries, err := setupPayload.ReadDir("setup-payload")
	if err != nil || len(entries) != len(setupNames)+1 {
		return nil, setupInventory{}, errors.Join(invalid, err)
	}
	data := make(map[string][]byte, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		allowed := name == "inventory.json"
		for _, expected := range setupNames {
			allowed = allowed || name == expected
		}
		if !allowed || entry.IsDir() {
			return nil, setupInventory{}, invalid
		}
		data[name], err = setupPayload.ReadFile("setup-payload/" + name)
		if err != nil {
			return nil, setupInventory{}, errors.Join(invalid, err)
		}
	}
	inventory, err := parseSetupInventory(data["inventory.json"])
	if err != nil {
		return nil, setupInventory{}, err
	}
	for _, name := range setupNames {
		digest := sha256.Sum256(data[name])
		if hex.EncodeToString(digest[:]) != inventory.Files[name] {
			return nil, setupInventory{}, errors.New("embedded setup file digest differs from inventory")
		}
	}
	manifest, err := parseManifest(data["build.json"])
	if err != nil {
		return nil, setupInventory{}, err
	}
	for _, name := range payloadNames[:3] {
		if inventory.Files[name] != manifest.Files[name] {
			return nil, setupInventory{}, errors.New("embedded setup file digest differs from build manifest")
		}
	}
	if inventory.Files["easytier-windows.patch"] != patchSHA256 {
		return nil, setupInventory{}, errors.New("embedded setup patch differs from fixed source")
	}
	return data, inventory, nil
}

func checkSetupObject(file *os.File, directory bool) error {
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &info); err != nil {
		return fmt.Errorf("read setup object attributes: %w", err)
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_READONLY != 0 {
		return errors.New("setup object is readonly")
	}
	return withoutNamedStreams(file, directory)
}

func checkCompleteSetup(payload *Payload, inventory setupInventory) error {
	if len(payload.children) != len(setupNames) {
		return errors.New("setup directory does not contain exactly the embedded files")
	}
	if err := checkSetupObject(payload.directory, true); err != nil {
		return err
	}
	for _, name := range setupNames {
		file := payload.children[name]
		if file == nil {
			return errors.New("setup directory filename differs from embedded inventory")
		}
		if err := checkSetupObject(file, false); err != nil {
			return err
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return fmt.Errorf("rewind setup file for inventory: %w", err)
		}
		digest := sha256.New()
		if _, err := io.Copy(digest, file); err != nil {
			return fmt.Errorf("hash setup file: %w", err)
		}
		if hex.EncodeToString(digest.Sum(nil)) != inventory.Files[name] {
			return errors.New("installed setup file digest differs from embedded inventory")
		}
	}
	return nil
}

func writeSetupFile(file *os.File, data []byte) error {
	written, err := file.Write(data)
	if err != nil {
		return err
	}
	if written != len(data) {
		return io.ErrShortWrite
	}
	return file.Sync()
}

// Install creates the fixed machine payload from the embedded build.
func Install() error {
	return install(writeSetupFile)
}

func install(write func(*os.File, []byte) error) (err error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := setupAdministrator(); err != nil {
		return err
	}
	data, inventory, err := embeddedSetup()
	if err != nil {
		return err
	}
	ancestors, target, err := openAncestors()
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, ancestors.Close()) }()
	initial := &Payload{}
	var created []setupObject
	defer func() {
		err = errors.Join(err, initial.Close())
		if err != nil && len(created) != 0 {
			err = errors.Join(err, rollbackCreated(ancestors, target, created))
		}
	}()
	sd, err := windows.SecurityDescriptorFromString("O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)")
	if err != nil {
		return fmt.Errorf("prepare setup creation descriptor: %w", err)
	}
	attributes := &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	targetName, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	if err := windows.CreateDirectory(targetName, attributes); err != nil {
		return fmt.Errorf("create new setup directory: %w", err)
	}
	created = append(created, setupObject{path: target})
	handle, err := windows.CreateFile(targetName, windows.FILE_READ_ATTRIBUTES|windows.READ_CONTROL|windows.FILE_LIST_DIRECTORY, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return fmt.Errorf("open new setup directory; preserving unidentified object: %w", err)
	}
	directory := os.NewFile(uintptr(handle), target)
	initial.files = append(initial.files, directory)
	var identity windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &identity); err != nil {
		return fmt.Errorf("identify new setup directory; preserving object: %w", err)
	}
	created[0].identity = &identity
	if err := checkPayloadObject(directory, true, true, false); err != nil {
		return err
	}
	if err := checkSetupObject(directory, true); err != nil {
		return err
	}
	for _, name := range setupNames {
		path := filepath.Join(target, name)
		pathName, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return err
		}
		handle, err := windows.CreateFile(pathName, windows.GENERIC_WRITE|windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ, attributes, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
		if err != nil {
			return fmt.Errorf("create new setup file: %w", err)
		}
		file := os.NewFile(uintptr(handle), path)
		initial.files = append(initial.files, file)
		created = append(created, setupObject{path: path})
		var identity windows.ByHandleFileInformation
		if err := windows.GetFileInformationByHandle(handle, &identity); err != nil {
			return fmt.Errorf("identify new setup file; preserving object: %w", err)
		}
		created[len(created)-1].identity = &identity
		if err := checkPayloadObject(file, false, true, false); err != nil {
			return err
		}
		if err := checkSetupObject(file, false); err != nil {
			return err
		}
		if err := write(file, data[name]); err != nil {
			return fmt.Errorf("write setup file: %w", err)
		}
	}
	if err := initial.Close(); err != nil {
		return err
	}
	payload, err := OpenInstalled()
	if err != nil {
		return err
	}
	verifyErr := checkCompleteSetup(payload, inventory)
	return errors.Join(verifyErr, payload.Close())
}

func deleteSetupObjects(payload *Payload) error {
	for len(payload.files) != 0 {
		index := len(payload.files) - 1
		file := payload.files[index]
		remove := byte(1)
		if err := windows.SetFileInformationByHandle(windows.Handle(file.Fd()), windows.FileDispositionInfo, &remove, 1); err != nil {
			return fmt.Errorf("mark setup object for deletion: %w", err)
		}
		closeErr := file.Close()
		payload.files = payload.files[:index]
		delete(payload.children, filepath.Base(file.Name()))
		if file == payload.directory {
			payload.directory = nil
			return closeErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return errors.New("setup directory deletion handle is missing")
}

func rollbackCreated(ancestors *Payload, target string, created []setupObject) (err error) {
	if len(created) == 0 {
		return nil
	}
	if ancestors == nil || len(ancestors.files) == 0 || target != filepath.Join(ancestors.files[len(ancestors.files)-1].Name(), "Open Remote Network") || created[0].path != target {
		return errors.New("rollback does not have the retained fixed setup ancestors")
	}
	expected := make(map[string]*windows.ByHandleFileInformation, len(created))
	for index, object := range created {
		name := ""
		if index != 0 {
			name = filepath.Base(object.path)
			allowed := false
			for _, candidate := range setupNames {
				allowed = allowed || name == candidate
			}
			if !allowed || object.path != filepath.Join(target, name) {
				return errors.New("rollback object is not a fixed setup child")
			}
		}
		if object.identity == nil {
			return errors.New("rollback object identity is missing; preserving setup directory")
		}
		if _, duplicate := expected[name]; duplicate {
			return errors.New("rollback object identity is duplicated")
		}
		expected[name] = object.identity
	}
	payload := &Payload{children: make(map[string]*os.File, len(created)-1)}
	defer func() { err = errors.Join(err, payload.Close()) }()
	directory, err := payload.open(target, true, true, false, true)
	if err != nil {
		return err
	}
	payload.directory = directory
	names, err := directory.Readdirnames(-1)
	if err != nil {
		return fmt.Errorf("enumerate rollback setup directory: %w", err)
	}
	if len(names) != len(created)-1 {
		return errors.New("rollback directory contains unknown or missing objects; preserving it")
	}
	for _, name := range names {
		if _, known := expected[name]; !known || name == "" {
			return errors.New("rollback directory contains an unknown object; preserving it")
		}
		file, err := payload.open(filepath.Join(target, name), false, true, false, true)
		if err != nil {
			return err
		}
		payload.children[name] = file
	}
	for name, identity := range expected {
		file := directory
		if name != "" {
			file = payload.children[name]
		}
		var actual windows.ByHandleFileInformation
		if err := windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &actual); err != nil {
			return fmt.Errorf("read rollback object identity: %w", err)
		}
		if actual.VolumeSerialNumber != identity.VolumeSerialNumber || actual.FileIndexHigh != identity.FileIndexHigh || actual.FileIndexLow != identity.FileIndexLow || actual.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != identity.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) {
			return errors.New("rollback object identity changed; preserving setup directory")
		}
		if err := checkSetupObject(file, name == ""); err != nil {
			return err
		}
	}
	return deleteSetupObjects(payload)
}

// Uninstall removes only the unchanged payload authorized by this setup build.
func Uninstall() (err error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := setupAdministrator(); err != nil {
		return err
	}
	_, inventory, err := embeddedSetup()
	if err != nil {
		return err
	}
	payload, err := openInstalled(true)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, payload.Close()) }()
	if err := checkCompleteSetup(payload, inventory); err != nil {
		return err
	}
	return deleteSetupObjects(payload)
}
