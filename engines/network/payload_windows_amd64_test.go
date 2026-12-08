package network

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

const fixtureSDDL = "O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)"

type fixtureObject struct {
	path     string
	identity *windows.ByHandleFileInformation
	active   bool
}

type nativeFixture struct {
	t       *testing.T
	objects []*fixtureObject
}

func fixturePointer(t *testing.T, path string) *uint16 {
	t.Helper()
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal("invalid fixture path")
	}
	return p
}

func fixtureAttributes(t *testing.T, sddl string) *windows.SecurityAttributes {
	t.Helper()
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		t.Fatal("invalid fixture security descriptor")
	}
	return &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
}

func fixtureOpen(path string, access uint32) (windows.Handle, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return windows.InvalidHandle, err
	}
	return windows.CreateFile(p, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
}

func newNativeFixture(t *testing.T) *nativeFixture {
	t.Helper()
	f := &nativeFixture{t: t}
	t.Cleanup(f.cleanup)
	return f
}

func (f *nativeFixture) record(path string, handle windows.Handle) {
	f.t.Helper()
	object := &fixtureObject{path: path, active: true}
	f.objects = append(f.objects, object)
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(handle, &info) != nil {
		f.t.Fatal("cannot record fixture identity")
	}
	object.identity = &info
}

func (f *nativeFixture) directory(path, sddl string) {
	f.t.Helper()
	if err := windows.CreateDirectory(fixturePointer(f.t, path), fixtureAttributes(f.t, sddl)); err != nil {
		f.t.Fatalf("cannot create new fixture directory: %v", err)
	}
	// Record immediately, before opening the newly created directory.
	object := &fixtureObject{path: path, active: true}
	f.objects = append(f.objects, object)
	handle, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES)
	if err != nil {
		f.t.Fatal("cannot open new fixture directory")
	}
	defer windows.CloseHandle(handle)
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(handle, &info) != nil {
		f.t.Fatal("cannot record new fixture directory")
	}
	object.identity = &info
}

func (f *nativeFixture) file(path, sddl string, source io.Reader) {
	f.t.Helper()
	handle, err := windows.CreateFile(fixturePointer(f.t, path), windows.GENERIC_WRITE|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ, fixtureAttributes(f.t, sddl), windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		f.t.Fatalf("cannot create new fixture file: %v", err)
	}
	f.record(path, handle)
	file := os.NewFile(uintptr(handle), path)
	_, copyErr := io.Copy(file, source)
	closeErr := file.Close()
	if err := errors.Join(copyErr, closeErr); err != nil {
		f.t.Fatalf("cannot write fixture file: %v", err)
	}
}

func (f *nativeFixture) install(target, source string) {
	f.t.Helper()
	f.directory(target, fixtureSDDL)
	for _, name := range payloadNames {
		input, err := os.Open(filepath.Join(source, name))
		if err != nil {
			f.t.Fatal("cannot read current-build fixture source")
		}
		func() {
			defer input.Close()
			f.file(filepath.Join(target, name), fixtureSDDL, input)
		}()
	}
}

func (f *nativeFixture) descriptor(path, sddl string) {
	f.t.Helper()
	sd := fixtureAttributes(f.t, sddl).SecurityDescriptor
	owner, _, err := sd.Owner()
	if err != nil {
		f.t.Fatal("cannot read fixture owner")
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		f.t.Fatal("cannot read fixture DACL")
	}
	control, _, err := sd.Control()
	if err != nil {
		f.t.Fatal("cannot read fixture descriptor control")
	}
	flags := windows.SECURITY_INFORMATION(windows.OWNER_SECURITY_INFORMATION | windows.DACL_SECURITY_INFORMATION | windows.UNPROTECTED_DACL_SECURITY_INFORMATION)
	if control&windows.SE_DACL_PROTECTED != 0 {
		flags = windows.OWNER_SECURITY_INFORMATION | windows.DACL_SECURITY_INFORMATION | windows.PROTECTED_DACL_SECURITY_INFORMATION
	}
	handle, err := fixtureOpen(path, windows.READ_CONTROL|windows.WRITE_OWNER|windows.WRITE_DAC)
	if err != nil {
		f.t.Fatal("cannot open fixture security descriptor")
	}
	defer windows.CloseHandle(handle)
	if err := windows.SetSecurityInfo(handle, windows.SE_FILE_OBJECT, flags, owner, nil, dacl, nil); err != nil {
		f.t.Fatalf("cannot change fixture security descriptor: %v (status %d)", err, err)
	}
}

func (f *nativeFixture) symbolicLink(path, target string, directory bool) {
	f.t.Helper()
	var flags uint32
	if directory {
		flags = windows.SYMBOLIC_LINK_FLAG_DIRECTORY
	}
	if err := windows.CreateSymbolicLink(fixturePointer(f.t, path), fixturePointer(f.t, target), flags); err != nil {
		f.t.Fatalf("cannot create fixture reparse point: %v", err)
	}
	object := &fixtureObject{path: path, active: true}
	f.objects = append(f.objects, object)
	handle, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES)
	if err != nil {
		f.t.Fatal("cannot open new fixture reparse point")
	}
	var info windows.ByHandleFileInformation
	infoErr := windows.GetFileInformationByHandle(handle, &info)
	closeErr := windows.CloseHandle(handle)
	if errors.Join(infoErr, closeErr) != nil {
		f.t.Fatal("cannot record new fixture reparse point")
	}
	object.identity = &info
	// CreateSymbolicLink has no SecurityAttributes argument. Secure the link itself,
	// through a no-follow handle, before asking the verifier to inspect it.
	f.descriptor(path, fixtureSDDL)
}

func (f *nativeFixture) hardLink(path, target string) {
	f.t.Helper()
	if err := windows.CreateHardLink(fixturePointer(f.t, path), fixturePointer(f.t, target), 0); err != nil {
		f.t.Fatalf("cannot create fixture hard link: %v", err)
	}
	object := &fixtureObject{path: path, active: true}
	f.objects = append(f.objects, object)
	handle, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES)
	if err != nil {
		f.t.Fatal("cannot open new fixture hard link")
	}
	defer windows.CloseHandle(handle)
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(handle, &info) != nil {
		f.t.Fatal("cannot record new fixture hard link")
	}
	object.identity = &info
}

func (f *nativeFixture) remove(object *fixtureObject) error {
	if !object.active {
		return nil
	}
	if object.identity == nil {
		return errors.New("fixture identity missing; preserving object")
	}
	handle, err := fixtureOpen(object.path, windows.FILE_READ_ATTRIBUTES)
	if err != nil {
		return errors.New("cannot reopen owned fixture object")
	}
	var info windows.ByHandleFileInformation
	infoErr := windows.GetFileInformationByHandle(handle, &info)
	closeErr := windows.CloseHandle(handle)
	if errors.Join(infoErr, closeErr) != nil || info.VolumeSerialNumber != object.identity.VolumeSerialNumber || info.FileIndexHigh != object.identity.FileIndexHigh || info.FileIndexLow != object.identity.FileIndexLow || info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != object.identity.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) {
		return errors.New("fixture identity changed; preserving object")
	}
	p := fixturePointer(f.t, object.path)
	if info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0 {
		err = windows.RemoveDirectory(p)
	} else {
		err = windows.DeleteFile(p)
	}
	if err == nil {
		object.active = false
	}
	return err
}

func (f *nativeFixture) removePath(path string) {
	f.t.Helper()
	for _, object := range f.objects {
		if object.path == path && object.active {
			if err := f.remove(object); err != nil {
				f.t.Fatalf("cannot remove owned fixture object: %v", err)
			}
			return
		}
	}
	f.t.Fatal("fixture deletion was not recorded")
}

func (f *nativeFixture) cleanup() {
	for index := len(f.objects) - 1; index >= 0; index-- {
		if err := f.remove(f.objects[index]); err != nil {
			f.t.Errorf("exact fixture cleanup failed: %v", err)
		}
	}
}

func (f *nativeFixture) rejected() {
	f.t.Helper()
	payload, err := OpenInstalled()
	if payload != nil {
		if closeErr := payload.Close(); closeErr != nil {
			f.t.Errorf("cannot close unexpected payload: %v", closeErr)
		}
	}
	if err == nil {
		f.t.Error("unsafe fixture accepted")
	}
	// DELETE access detects leaked ancestor handles too; write and restore a byte
	// of every ordinary file to prove parse/hash failures released their handles.
	for _, object := range f.objects {
		if !object.active {
			continue
		}
		handle, err := fixtureOpen(object.path, windows.GENERIC_READ|windows.GENERIC_WRITE|windows.DELETE)
		if err != nil {
			f.t.Errorf("rejected payload left a conflicting handle: %v", err)
			continue
		}
		file := os.NewFile(uintptr(handle), object.path)
		if object.identity.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
			var first [1]byte
			if _, err := file.ReadAt(first[:], 0); err != nil {
				f.t.Errorf("cannot read released fixture byte: %v", err)
			} else if _, err := file.WriteAt(first[:], 0); err != nil {
				f.t.Errorf("cannot write released fixture byte: %v", err)
			}
		}
		if err := file.Close(); err != nil {
			f.t.Errorf("cannot close release-check handle: %v", err)
		}
	}
}

func fixtureSibling(t *testing.T, programFiles string) string {
	t.Helper()
	var suffix [16]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		t.Fatal("cannot name isolated fixture source")
	}
	return filepath.Join(programFiles, "Open Remote Network test-"+hex.EncodeToString(suffix[:]))
}

func checkedElevation(t *testing.T, token windows.Token) bool {
	t.Helper()
	var elevated, length uint32
	err := windows.GetTokenInformation(token, windows.TokenElevation, (*byte)(unsafe.Pointer(&elevated)), uint32(unsafe.Sizeof(elevated)), &length)
	if err != nil || length != uint32(unsafe.Sizeof(elevated)) {
		t.Fatal("cannot query token elevation")
	}
	return elevated != 0
}

func fixtureGuard(t *testing.T) (programFiles, target, source string) {
	t.Helper()
	if os.Getenv("GITHUB_ACTIONS") != "true" || os.Getenv("RUNNER_ENVIRONMENT") != "github-hosted" || os.Getenv("RUNNER_OS") != "Windows" || os.Getenv("OPEN_REMOTE_NETWORK_VM_TEST") != "1" {
		t.Fatal("native fixture requires an explicitly enabled disposable hosted Windows runner")
	}
	for _, name := range []string{"OPEN_REMOTE_NETWORK_TEST_USER", "OPEN_REMOTE_NETWORK_TEST_PASSWORD", "OPEN_REMOTE_NETWORK_TEST_SID", "OPEN_REMOTE_NETWORK_TEST_SOURCE", "GITHUB_WORKSPACE"} {
		if os.Getenv(name) == "" {
			t.Fatal("required disposable fixture environment is absent")
		}
	}
	administrators, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		t.Fatal("cannot identify administrator group")
	}
	member, err := windows.Token(0).IsMember(administrators)
	if err != nil || !member || !checkedElevation(t, windows.GetCurrentProcessToken()) {
		t.Fatal("native fixture requires an elevated administrator")
	}
	source = os.Getenv("OPEN_REMOTE_NETWORK_TEST_SOURCE")
	if !filepath.IsAbs(source) || !strings.EqualFold(filepath.Clean(source), filepath.Join(os.Getenv("GITHUB_WORKSPACE"), "local", "network-core")) {
		t.Fatal("fixture source must be the current workspace network build")
	}
	programFiles, err = windows.KnownFolderPath(windows.FOLDERID_ProgramFilesX64, 0)
	if err != nil {
		t.Fatal("cannot locate fixed machine fixture directory")
	}
	target = filepath.Join(programFiles, "Open Remote Network")
	if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("fixed payload fixture target must initially be absent")
	}
	return programFiles, target, source
}

func TestInstalledFixture(t *testing.T) {
	programFiles, target, source := fixtureGuard(t)
	core := filepath.Join(target, "easytier-core.exe")
	manifest := filepath.Join(target, "build.json")

	t.Run("trusted-extra-and-sharing-locks", func(t *testing.T) {
		f := newNativeFixture(t)
		f.install(target, source)
		f.file(filepath.Join(target, "NOTICE.txt"), fixtureSDDL, strings.NewReader("trusted notice\n"))
		sibling := fixtureSibling(t, programFiles)
		f.directory(sibling, fixtureSDDL)
		replacement := filepath.Join(sibling, "replacement.exe")
		f.file(replacement, fixtureSDDL, strings.NewReader("replacement fixture\n"))
		var coreObject, replacementObject *fixtureObject
		for _, object := range f.objects {
			switch object.path {
			case core:
				coreObject = object
			case replacement:
				replacementObject = object
			}
		}
		if coreObject == nil || replacementObject == nil {
			t.Fatal("replacement fixture identities were not recorded")
		}
		snapshot := func(object *fixtureObject) string {
			t.Helper()
			handle, err := fixtureOpen(object.path, windows.GENERIC_READ|windows.FILE_READ_ATTRIBUTES)
			if err != nil {
				t.Fatalf("cannot read replacement fixture state: %v", err)
			}
			file := os.NewFile(uintptr(handle), object.path)
			var info windows.ByHandleFileInformation
			infoErr := windows.GetFileInformationByHandle(handle, &info)
			digest := sha256.New()
			_, readErr := io.Copy(digest, file)
			closeErr := file.Close()
			if err := errors.Join(infoErr, readErr, closeErr); err != nil {
				t.Fatalf("cannot snapshot replacement fixture: %v", err)
			}
			if info.VolumeSerialNumber != object.identity.VolumeSerialNumber || info.FileIndexHigh != object.identity.FileIndexHigh || info.FileIndexLow != object.identity.FileIndexLow {
				t.Fatalf("replacement fixture identity changed: %s", object.path)
			}
			return hex.EncodeToString(digest.Sum(nil))
		}
		coreDigest, replacementDigest := snapshot(coreObject), snapshot(replacementObject)
		replace := func() error {
			err := windows.MoveFileEx(fixturePointer(t, replacement), fixturePointer(t, core), windows.MOVEFILE_REPLACE_EXISTING)
			if err == nil {
				coreObject.active = false
				replacementObject.path = core
			}
			return err
		}
		payload, err := OpenInstalled()
		if err != nil {
			t.Fatalf("trusted fixture rejected: %v", err)
		}
		t.Cleanup(func() {
			if err := payload.Close(); err != nil {
				t.Errorf("cannot close trusted payload: %v", err)
			}
		})
		if !strings.EqualFold(payload.CorePath, core) {
			t.Error("returned core path differs from fixed fixture")
		}
		for name, access := range map[string]uint32{"write": windows.GENERIC_WRITE, "delete-access": windows.DELETE} {
			handle, err := fixtureOpen(core, access)
			if err == nil {
				windows.CloseHandle(handle)
			}
			if !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
				t.Errorf("held payload did not block %s with a sharing violation: %v", name, err)
			}
		}
		for name, attempt := range map[string]func() error{
			"rename": func() error {
				err := windows.MoveFileEx(fixturePointer(t, core), fixturePointer(t, core+".renamed"), 0)
				if err == nil {
					coreObject.path = core + ".renamed"
				}
				return err
			},
			"delete": func() error {
				err := windows.DeleteFile(fixturePointer(t, core))
				if err == nil {
					coreObject.active = false
				}
				return err
			},
		} {
			if err := attempt(); !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
				t.Fatalf("held payload did not block %s with a sharing violation: %v", name, err)
			}
		}
		// FileRenameInformation permits ACCESS_DENIED when replacing an open target.
		if err := replace(); !errors.Is(err, windows.ERROR_ACCESS_DENIED) && !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
			t.Fatalf("held payload did not block replacement with ACCESS_DENIED or a sharing violation: %v", err)
		}
		if snapshot(coreObject) != coreDigest || snapshot(replacementObject) != replacementDigest {
			t.Fatal("blocked replacement changed target or source bytes")
		}
		if err := payload.Close(); err != nil {
			t.Fatalf("cannot release trusted payload locks: %v", err)
		}
		if err := replace(); err != nil {
			t.Fatalf("replacement still failed after payload close: %v", err)
		}
		if snapshot(replacementObject) != replacementDigest {
			t.Fatal("replacement target does not contain the original source bytes")
		}
		if _, err := os.Lstat(replacement); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("successful replacement left its source path: %v", err)
		}
	})

	t.Run("core-path-preserves-opened-name", func(t *testing.T) {
		f := newNativeFixture(t)
		f.install(target, source)
		var object *fixtureObject
		for _, candidate := range f.objects {
			if candidate.path == core {
				object = candidate
				break
			}
		}
		if object == nil {
			t.Fatal("core fixture identity was not recorded")
		}
		actual := filepath.Join(target, "EASYTIER-CORE.EXE")
		// Two moves preserve the actual entry spelling even on a directory that
		// treats a direct case-only move as a no-op.
		for _, destination := range []string{fixtureSibling(t, target), actual} {
			if err := windows.MoveFileEx(fixturePointer(t, object.path), fixturePointer(t, destination), 0); err != nil {
				t.Fatalf("cannot rename owned core fixture: %v", err)
			}
			object.path = destination
		}
		payload, err := OpenInstalled()
		if err != nil {
			t.Fatalf("trusted uppercase core fixture rejected: %v", err)
		}
		if payload.CorePath != actual {
			t.Errorf("core path does not preserve the checked entry name: %q", payload.CorePath)
		}
		if err := payload.Close(); err != nil {
			t.Errorf("cannot close uppercase core fixture: %v", err)
		}
	})

	mutations := []struct {
		name  string
		apply func(*testing.T, *nativeFixture)
	}{
		{"missing-file", func(t *testing.T, f *nativeFixture) { f.removePath(core) }},
		{"unicode-name-is-not-required-file", func(t *testing.T, f *nativeFixture) {
			wintun := filepath.Join(target, "wintun.dll")
			renamed := filepath.Join(target, "W\u0130NTUN.DLL")
			for _, object := range f.objects {
				if object.path == wintun {
					if err := windows.MoveFileEx(fixturePointer(t, wintun), fixturePointer(t, renamed), 0); err != nil {
						t.Fatalf("cannot rename owned Wintun fixture: %v", err)
					}
					object.path = renamed
					return
				}
			}
			t.Fatal("Wintun fixture identity was not recorded")
		}},
		{"hash-mismatch", func(t *testing.T, f *nativeFixture) {
			if os.WriteFile(core, []byte("different fixture bytes"), 0600) != nil {
				t.Fatal("cannot corrupt fixture bytes")
			}
		}},
		{"malformed-json", func(t *testing.T, f *nativeFixture) {
			if os.WriteFile(manifest, []byte("{"), 0600) != nil {
				t.Fatal("cannot corrupt fixture manifest")
			}
		}},
		{"unknown-json", func(t *testing.T, f *nativeFixture) {
			data, err := os.ReadFile(manifest)
			if err != nil {
				t.Fatal("cannot read fixture manifest")
			}
			if os.WriteFile(manifest, []byte(strings.Replace(string(data), "{", `{"unknown":true,`, 1)), 0600) != nil {
				t.Fatal("cannot extend fixture manifest")
			}
		}},
		{"writable-file", func(t *testing.T, f *nativeFixture) { f.descriptor(core, fixtureSDDL+"(A;;FW;;;BU)") }},
		{"writable-directory", func(t *testing.T, f *nativeFixture) { f.descriptor(target, fixtureSDDL+"(A;;FW;;;BU)") }},
		{"untrusted-owner", func(t *testing.T, f *nativeFixture) {
			user, err := windows.GetCurrentProcessToken().GetTokenUser()
			if err != nil || trustedSID(user.User.Sid) {
				t.Fatal("fixture requires a nonallowlisted administrator user owner")
			}
			f.descriptor(core, strings.Replace(fixtureSDDL, "O:BA", "O:"+user.User.Sid.String(), 1))
		}},
		{"unprotected-dacl", func(t *testing.T, f *nativeFixture) { f.descriptor(core, strings.Replace(fixtureSDDL, "D:P", "D:", 1)) }},
		{"extra-writable-dll", func(t *testing.T, f *nativeFixture) {
			f.file(filepath.Join(target, "extra.dll"), fixtureSDDL+"(A;;FW;;;BU)", strings.NewReader("extra fixture bytes"))
		}},
		{"subdirectory", func(t *testing.T, f *nativeFixture) { f.directory(filepath.Join(target, "nested"), fixtureSDDL) }},
		{"reparse-file", func(t *testing.T, f *nativeFixture) {
			f.removePath(core)
			f.symbolicLink(core, filepath.Join(source, "easytier-core.exe"), false)
		}},
		{"multiple-hard-links", func(t *testing.T, f *nativeFixture) { f.hardLink(filepath.Join(target, "second-core.exe"), core) }},
	}
	for _, mutation := range mutations {
		t.Run(mutation.name, func(t *testing.T) {
			f := newNativeFixture(t)
			f.install(target, source)
			mutation.apply(t, f)
			f.rejected()
		})
	}
	t.Run("reparse-directory", func(t *testing.T) {
		f := newNativeFixture(t)
		sibling := fixtureSibling(t, programFiles)
		f.install(sibling, source)
		f.symbolicLink(target, sibling, true)
		f.rejected()
	})
	t.Run("preexisting-write-handle", func(t *testing.T) {
		f := newNativeFixture(t)
		f.install(target, source)
		handle, err := fixtureOpen(core, windows.GENERIC_WRITE)
		if err != nil {
			t.Fatal("cannot hold conflicting fixture write handle")
		}
		defer windows.CloseHandle(handle)
		f.rejected()
	})
	t.Run("ordinary-user", func(t *testing.T) {
		f := newNativeFixture(t)
		f.install(target, source)
		ordinaryUserFixture(t, f, programFiles, target, core)
	})
}

func asOrdinaryFixture(t *testing.T, callback func()) {
	t.Helper()
	sid, err := windows.StringToSid(os.Getenv("OPEN_REMOTE_NETWORK_TEST_SID"))
	if err != nil {
		t.Fatal("invalid disposable account SID")
	}
	user := fixturePointer(t, os.Getenv("OPEN_REMOTE_NETWORK_TEST_USER"))
	credential := fixturePointer(t, os.Getenv("OPEN_REMOTE_NETWORK_TEST_PASSWORD"))
	domain := fixturePointer(t, ".")
	var token windows.Token
	logonUser := windows.NewLazySystemDLL("advapi32.dll").NewProc("LogonUserW")
	result, _, _ := logonUser.Call(uintptr(unsafe.Pointer(user)), uintptr(unsafe.Pointer(domain)), uintptr(unsafe.Pointer(credential)), 3, 0, uintptr(unsafe.Pointer(&token)))
	if result == 0 {
		t.Fatal("cannot log on disposable ordinary account")
	}
	defer token.Close()
	administrators, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		t.Fatal("cannot identify administrator group")
	}
	member, err := token.IsMember(administrators)
	if err != nil || member || checkedElevation(t, token) {
		t.Fatal("disposable account token is not proven non-administrative")
	}
	groups, err := token.GetTokenGroups()
	if err != nil {
		t.Fatal("cannot query disposable account groups")
	}
	for _, group := range groups.AllGroups() {
		if group.Sid.Equals(administrators) {
			t.Fatal("disposable account has an administrator group, including deny-only membership")
		}
	}
	runtime.LockOSThread()
	if windows.SetThreadToken(nil, token) != nil {
		runtime.UnlockOSThread()
		t.Fatal("cannot impersonate disposable ordinary account")
	}
	defer func() {
		if windows.RevertToSelf() != nil {
			// Never return an impersonating thread to Go's scheduler.
			os.Exit(1)
		}
		runtime.UnlockOSThread()
	}()
	var effective windows.Token
	if windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &effective) != nil {
		t.Fatal("cannot query effective fixture thread token")
	}
	effectiveUser, userErr := effective.GetTokenUser()
	closeErr := effective.Close()
	if errors.Join(userErr, closeErr) != nil || !effectiveUser.User.Sid.Equals(sid) {
		t.Fatal("effective fixture identity differs from disposable account")
	}
	callback()
}

func ordinaryUserFixture(t *testing.T, f *nativeFixture, programFiles, target, core string) {
	t.Helper()
	sid, err := windows.StringToSid(os.Getenv("OPEN_REMOTE_NETWORK_TEST_SID"))
	if err != nil {
		t.Fatal("invalid disposable account SID")
	}
	sibling := fixtureSibling(t, programFiles)
	userSDDL := "O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;" + sid.String() + ")"
	f.directory(sibling, userSDDL)
	replacement := filepath.Join(sibling, "replacement.exe")
	f.file(replacement, userSDDL, strings.NewReader("ordinary user replacement fixture\n"))
	asOrdinaryFixture(t, func() {
		payload, err := OpenInstalled()
		if err != nil {
			t.Fatalf("ordinary user cannot verify trusted fixture: %v", err)
		}
		if err := payload.Close(); err != nil {
			t.Fatalf("cannot release ordinary-user payload locks: %v", err)
		}

		// A writable and deletable source on the same volume isolates the target ACL
		// from source-access and cross-volume failures during replacement.
		handle, err := fixtureOpen(replacement, windows.GENERIC_WRITE|windows.DELETE)
		if err != nil {
			t.Fatal("ordinary user replacement source is not writable and deletable")
		}
		if windows.CloseHandle(handle) != nil {
			t.Fatal("cannot close replacement source proof handle")
		}
		for name, access := range map[string]uint32{"write": windows.GENERIC_WRITE, "write-dac-open": windows.WRITE_DAC} {
			handle, err := fixtureOpen(core, access)
			if err == nil {
				windows.CloseHandle(handle)
			}
			if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
				t.Errorf("ordinary-user %s did not fail with ACCESS_DENIED: %v", name, err)
			}
		}
		handle, err = windows.CreateFile(fixturePointer(t, filepath.Join(target, "ordinary-user-created.txt")), windows.GENERIC_WRITE|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ, nil, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
		if err == nil {
			f.record(filepath.Join(target, "ordinary-user-created.txt"), handle)
			windows.CloseHandle(handle)
		}
		if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			t.Errorf("ordinary-user create did not fail with ACCESS_DENIED: %v", err)
		}
		dacl, _, err := fixtureAttributes(t, fixtureSDDL).SecurityDescriptor.DACL()
		if err != nil {
			t.Fatal("cannot prepare fixture DACL attack")
		}
		for name, attempt := range map[string]func() error{
			"replace": func() error {
				return windows.MoveFileEx(fixturePointer(t, replacement), fixturePointer(t, core), windows.MOVEFILE_REPLACE_EXISTING)
			},
			"rename": func() error {
				return windows.MoveFileEx(fixturePointer(t, core), fixturePointer(t, core+".renamed"), 0)
			},
			"delete": func() error { return windows.DeleteFile(fixturePointer(t, core)) },
			"write-dac": func() error {
				return windows.SetNamedSecurityInfo(core, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
			},
		} {
			if err := attempt(); !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
				t.Errorf("ordinary-user %s did not fail with ACCESS_DENIED: %v", name, err)
			}
		}
	})
}
