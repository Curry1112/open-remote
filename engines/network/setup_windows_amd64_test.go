//go:build network_setup

package network

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func setupCommand(t *testing.T, success bool, args ...string) {
	t.Helper()
	command := filepath.Join(os.Getenv("GITHUB_WORKSPACE"), "local", "network-setup.exe")
	output, err := exec.Command(command, args...).CombinedOutput()
	if (err == nil) != success {
		t.Fatalf("setup command success=%v, want=%v: %v; %s", err == nil, success, err, output)
	}
}

func recordSetupFixture(t *testing.T, target string) *nativeFixture {
	t.Helper()
	f := newNativeFixture(t)
	for _, name := range append([]string{""}, setupNames[:]...) {
		path := filepath.Join(target, name)
		handle, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES)
		if err != nil {
			t.Fatalf("cannot record installed setup fixture: %v", err)
		}
		f.record(path, handle)
		if windows.CloseHandle(handle) != nil {
			t.Fatal("cannot close setup fixture identity handle")
		}
	}
	return f
}

func retiredSetupFixture(t *testing.T, f *nativeFixture) {
	t.Helper()
	for _, object := range f.objects {
		if object.active {
			if _, err := os.Lstat(object.path); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("setup did not remove an owned object: %v", err)
			}
			object.active = false
		}
	}
}

func setupSnapshot(t *testing.T, target string) map[string]string {
	t.Helper()
	info, err := os.Lstat(target)
	if err != nil {
		t.Fatalf("cannot inspect setup snapshot: %v", err)
	}
	paths := []string{target}
	if info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
		names, err := os.ReadDir(target)
		if err != nil {
			t.Fatalf("cannot list setup snapshot: %v", err)
		}
		for _, name := range names {
			paths = append(paths, filepath.Join(target, name.Name()))
		}
	}
	snapshot := make(map[string]string, len(paths))
	for _, path := range paths {
		handle, err := fixtureOpen(path, windows.GENERIC_READ|windows.READ_CONTROL)
		if err != nil {
			t.Fatalf("cannot open setup snapshot: %v", err)
		}
		file := os.NewFile(uintptr(handle), path)
		var info windows.ByHandleFileInformation
		infoErr := windows.GetFileInformationByHandle(handle, &info)
		sd, sdErr := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		var digest [32]byte
		if infoErr == nil && info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			buffer := make([]byte, windows.MAXIMUM_REPARSE_DATA_BUFFER_SIZE)
			var returned uint32
			infoErr = windows.DeviceIoControl(handle, windows.FSCTL_GET_REPARSE_POINT, nil, 0, &buffer[0], uint32(len(buffer)), &returned, nil)
			if infoErr == nil {
				digest = sha256.Sum256(buffer[:returned])
			}
		} else if infoErr == nil && info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
			hash := sha256.New()
			_, infoErr = io.Copy(hash, file)
			copy(digest[:], hash.Sum(nil))
		}
		closeErr := file.Close()
		if err := errors.Join(infoErr, sdErr, closeErr); err != nil {
			t.Fatalf("cannot capture setup snapshot: %v", err)
		}
		snapshot[path] = fmt.Sprintf("%08x:%08x:%08x:%08x:%s:%x", info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow, info.FileAttributes, sd.String(), digest)
	}
	return snapshot
}

func checkSetupSnapshot(t *testing.T, target string, before map[string]string) {
	t.Helper()
	if after := setupSnapshot(t, target); !reflect.DeepEqual(after, before) {
		t.Fatal("rejected operation changed setup identities, descriptors, names or bytes")
	}
}

func setupNamedStream(t *testing.T, path, name string) string {
	t.Helper()
	base, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES)
	if err != nil {
		t.Fatal("cannot inspect stream fixture base")
	}
	var identity windows.ByHandleFileInformation
	infoErr := windows.GetFileInformationByHandle(base, &identity)
	if errors.Join(infoErr, windows.CloseHandle(base)) != nil {
		t.Fatal("cannot record stream fixture base")
	}
	stream := path + ":" + name
	handle, err := windows.CreateFile(fixturePointer(t, stream), windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatalf("cannot create stream fixture: %v", err)
	}
	file := os.NewFile(uintptr(handle), stream)
	_, writeErr := file.WriteString("owned stream fixture\n")
	if errors.Join(writeErr, file.Close()) != nil {
		t.Fatal("cannot write stream fixture")
	}
	t.Cleanup(func() {
		handle, err := fixtureOpen(stream, windows.FILE_READ_ATTRIBUTES|windows.DELETE)
		if err != nil {
			t.Errorf("cannot reopen owned stream fixture: %v", err)
			return
		}
		defer windows.CloseHandle(handle)
		var actual windows.ByHandleFileInformation
		if windows.GetFileInformationByHandle(handle, &actual) != nil || actual.VolumeSerialNumber != identity.VolumeSerialNumber || actual.FileIndexHigh != identity.FileIndexHigh || actual.FileIndexLow != identity.FileIndexLow {
			t.Error("stream fixture identity changed; preserving it")
			return
		}
		// Delete this stream through its handle, even when the base is a directory.
		remove := byte(1)
		if err := windows.SetFileInformationByHandle(handle, windows.FileDispositionInfo, &remove, 1); err != nil {
			t.Errorf("cannot remove owned stream fixture: %v", err)
		}
	})
	return stream
}

func setupReadonly(t *testing.T, path string) {
	t.Helper()
	setAttributes := func(handle windows.Handle, attributes uint32) error {
		basic := struct {
			times      [4]int64
			attributes uint32
		}{attributes: attributes}
		return windows.SetFileInformationByHandle(handle, windows.FileBasicInfo, (*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic)))
	}
	handle, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES|windows.FILE_WRITE_ATTRIBUTES)
	if err != nil {
		t.Fatal("cannot open readonly fixture")
	}
	var identity windows.ByHandleFileInformation
	infoErr := windows.GetFileInformationByHandle(handle, &identity)
	if infoErr != nil || identity.FileAttributes&(windows.FILE_ATTRIBUTE_REPARSE_POINT|windows.FILE_ATTRIBUTE_DIRECTORY) != 0 {
		windows.CloseHandle(handle)
		t.Fatal("cannot identify readonly file fixture")
	}
	setErr := setAttributes(handle, identity.FileAttributes|windows.FILE_ATTRIBUTE_READONLY)
	closeErr := windows.CloseHandle(handle)
	t.Cleanup(func() {
		handle, err := fixtureOpen(path, windows.FILE_READ_ATTRIBUTES|windows.FILE_WRITE_ATTRIBUTES)
		if err != nil {
			t.Errorf("cannot reopen owned readonly fixture: %v", err)
			return
		}
		defer func() {
			if err := windows.CloseHandle(handle); err != nil {
				t.Errorf("cannot close readonly fixture handle: %v", err)
			}
		}()
		var actual windows.ByHandleFileInformation
		if windows.GetFileInformationByHandle(handle, &actual) != nil || actual.VolumeSerialNumber != identity.VolumeSerialNumber || actual.FileIndexHigh != identity.FileIndexHigh || actual.FileIndexLow != identity.FileIndexLow {
			t.Error("readonly fixture identity changed; preserving it")
			return
		}
		if err := setAttributes(handle, identity.FileAttributes); err != nil {
			t.Errorf("cannot restore owned readonly fixture attributes: %v", err)
		}
	})
	if errors.Join(setErr, closeErr) != nil {
		t.Fatal("cannot set owned readonly fixture attributes")
	}
}

func TestSetupFixture(t *testing.T) {
	programFiles, target, _ := fixtureGuard(t)
	core := filepath.Join(target, "easytier-core.exe")
	helper := filepath.Join(target, "network-helper.exe")
	setupExe := filepath.Join(os.Getenv("GITHUB_WORKSPACE"), "local", "network-setup.exe")
	if _, err := os.Stat(setupExe); err != nil {
		t.Fatal("current-build external setup is required")
	}
	t.Run("command-arguments", func(t *testing.T) {
		for _, args := range [][]string{nil, {"unknown"}, {"install", "extra"}, {"uninstall", "extra"}} {
			setupCommand(t, false, args...)
			if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("invalid command accessed the fixed target")
			}
		}
	})
	t.Run("install-and-uninstall", func(t *testing.T) {
		setupCommand(t, true, "install")
		f := recordSetupFixture(t, target)
		payload, err := OpenInstalled()
		if err != nil {
			t.Fatalf("installed payload rejected: %v", err)
		}
		if err := payload.Close(); err != nil {
			t.Fatal("cannot close installed payload")
		}
		entries, err := os.ReadDir(target)
		if err != nil || len(entries) != len(setupNames) {
			t.Fatal("setup did not install exactly the embedded files")
		}
		for _, name := range setupNames {
			want, readErr := os.ReadFile(filepath.Join(os.Getenv("GITHUB_WORKSPACE"), "engines", "network", "setup-payload", name))
			got, targetErr := os.ReadFile(filepath.Join(target, name))
			if errors.Join(readErr, targetErr) != nil || !bytes.Equal(want, got) {
				t.Fatalf("installed bytes differ from current build for %s", name)
			}
		}
		before := setupSnapshot(t, target)
		setupCommand(t, false, "install")
		checkSetupSnapshot(t, target, before)
		setupCommand(t, true, "uninstall")
		retiredSetupFixture(t, f)
		if _, err := os.Stat(setupExe); err != nil {
			t.Fatal("external setup was removed")
		}
		setupCommand(t, false, "uninstall")
	})
	for _, kind := range []string{"empty-directory", "file", "reparse", "sentinel-directory"} {
		t.Run("preexisting-"+kind, func(t *testing.T) {
			f := newNativeFixture(t)
			var sibling string
			switch kind {
			case "file":
				f.file(target, fixtureSDDL, strings.NewReader("existing target file\n"))
			case "reparse":
				sibling = fixtureSibling(t, programFiles)
				f.directory(sibling, fixtureSDDL)
				f.file(filepath.Join(sibling, "sentinel.txt"), fixtureSDDL, strings.NewReader("existing sentinel\n"))
				f.symbolicLink(target, sibling, true)
			default:
				f.directory(target, fixtureSDDL)
				if kind == "sentinel-directory" {
					f.file(filepath.Join(target, "sentinel.txt"), fixtureSDDL, strings.NewReader("existing sentinel\n"))
				}
			}
			before := setupSnapshot(t, target)
			var siblingBefore map[string]string
			if sibling != "" {
				siblingBefore = setupSnapshot(t, sibling)
			}
			setupCommand(t, false, "install")
			checkSetupSnapshot(t, target, before)
			if sibling != "" {
				checkSetupSnapshot(t, sibling, siblingBefore)
			}
		})
	}
	t.Run("ordinary-user", func(t *testing.T) {
		if err := Install(); err != nil {
			t.Fatalf("cannot install ordinary-user fixture: %v", err)
		}
		f := recordSetupFixture(t, target)
		before := setupSnapshot(t, target)
		for _, name := range setupNames {
			ordinaryUserFixture(t, f, programFiles, target, filepath.Join(target, name))
		}
		asOrdinaryFixture(t, func() {
			if err := Install(); !errors.Is(err, errSetupAdministrator) {
				t.Errorf("ordinary effective token was not explicitly denied installation: %v", err)
			}
			if err := Uninstall(); !errors.Is(err, errSetupAdministrator) {
				t.Errorf("ordinary effective token was not explicitly denied uninstallation: %v", err)
			}
		})
		checkSetupSnapshot(t, target, before)
	})
	mutations := []struct {
		name  string
		apply func(*testing.T, *nativeFixture) string
	}{
		{"unknown-file", func(t *testing.T, f *nativeFixture) string {
			f.file(filepath.Join(target, "unknown.txt"), fixtureSDDL, strings.NewReader("unknown bytes\n"))
			return ""
		}},
		{"subdirectory", func(t *testing.T, f *nativeFixture) string {
			f.directory(filepath.Join(target, "unknown"), fixtureSDDL)
			return ""
		}},
		{"reparse", func(t *testing.T, f *nativeFixture) string {
			f.symbolicLink(filepath.Join(target, "unknown-link"), core, false)
			return ""
		}},
		{"writable", func(t *testing.T, f *nativeFixture) string { f.descriptor(core, fixtureSDDL+"(A;;FW;;;BU)"); return "" }},
		{"readonly", func(t *testing.T, f *nativeFixture) string {
			setupReadonly(t, core)
			return ""
		}},
		{"corrupt-core", func(t *testing.T, f *nativeFixture) string {
			if err := os.WriteFile(core, []byte("corrupt owned core fixture"), 0600); err != nil {
				t.Fatal("cannot corrupt owned core fixture")
			}
			return ""
		}},
		{"corrupt-helper", func(t *testing.T, f *nativeFixture) string {
			data, err := os.ReadFile(helper)
			if err != nil || len(data) == 0 {
				t.Fatal("cannot read owned helper fixture")
			}
			data[0] ^= 1
			if err := os.WriteFile(helper, data, 0600); err != nil {
				t.Fatal("cannot corrupt owned helper fixture")
			}
			return ""
		}},
		{"missing-helper", func(t *testing.T, f *nativeFixture) string {
			f.removePath(helper)
			entries, err := os.ReadDir(target)
			if err != nil || len(entries) != len(setupNames)-1 {
				t.Fatalf("removing the owned helper must leave %d files: got %d, error: %v", len(setupNames)-1, len(entries), err)
			}
			return ""
		}},
		{"changed-manifest", func(t *testing.T, f *nativeFixture) string {
			path := filepath.Join(target, "build.json")
			data, err := os.ReadFile(path)
			if err != nil || os.WriteFile(path, append([]byte(" \n"), data...), 0600) != nil {
				t.Fatal("cannot change valid fixture manifest")
			}
			return ""
		}},
		{"core-ADS", func(t *testing.T, f *nativeFixture) string { return setupNamedStream(t, core, "owned") }},
		{"directory-ADS", func(t *testing.T, f *nativeFixture) string { return setupNamedStream(t, target, "owned") }},
		{"long-ADS", func(t *testing.T, f *nativeFixture) string {
			return setupNamedStream(t, core, strings.Repeat("x", 200))
		}},
	}
	for _, mutation := range mutations {
		t.Run("uninstall-rejects-"+mutation.name, func(t *testing.T) {
			if err := Install(); err != nil {
				t.Fatalf("cannot install refusal fixture: %v", err)
			}
			f := recordSetupFixture(t, target)
			stream := mutation.apply(t, f)
			before := setupSnapshot(t, target)
			if err := Uninstall(); err == nil {
				t.Fatal("unsafe uninstall fixture accepted")
			}
			checkSetupSnapshot(t, target, before)
			if stream != "" {
				data, err := os.ReadFile(stream)
				if err != nil || string(data) != "owned stream fixture\n" {
					t.Fatal("rejected uninstall lost named stream bytes")
				}
			}
		})
	}
	t.Run("no-delete-sharing", func(t *testing.T) {
		if err := Install(); err != nil {
			t.Fatalf("cannot install sharing fixture: %v", err)
		}
		f := recordSetupFixture(t, target)
		handle, err := windows.CreateFile(fixturePointer(t, core), windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
		if err != nil {
			t.Fatal("cannot hold conflicting setup fixture handle")
		}
		t.Cleanup(func() {
			if handle != windows.InvalidHandle {
				if err := windows.CloseHandle(handle); err != nil {
					t.Errorf("cannot release conflicting setup fixture handle: %v", err)
				}
			}
		})
		before := setupSnapshot(t, target)
		if err := Uninstall(); err == nil {
			t.Fatal("uninstall accepted a conflicting read handle")
		}
		checkSetupSnapshot(t, target, before)
		if err := windows.CloseHandle(handle); err != nil {
			t.Fatal("cannot release conflicting setup fixture handle")
		}
		handle = windows.InvalidHandle
		if err := Uninstall(); err != nil {
			t.Fatalf("uninstall failed after conflicting handle was released: %v", err)
		}
		retiredSetupFixture(t, f)
	})
	t.Run("stream-query-zero-file", func(t *testing.T) {
		f := newNativeFixture(t)
		f.directory(target, fixtureSDDL)
		path := filepath.Join(target, "empty.txt")
		f.file(path, fixtureSDDL, strings.NewReader(""))
		for _, path := range []string{target, path} {
			handle, err := fixtureOpen(path, windows.GENERIC_READ)
			if err != nil {
				t.Fatal("cannot open empty stream fixture")
			}
			file := os.NewFile(uintptr(handle), path)
			streamErr := withoutNamedStreams(file, path == target)
			if errors.Join(streamErr, file.Close()) != nil {
				t.Fatalf("plain directory or zero-byte file rejected: %v", streamErr)
			}
		}
	})
	for _, fault := range []string{"partial-write", "completed-write", "postverify"} {
		t.Run("install-rolls-back-"+fault, func(t *testing.T) {
			calls := 0
			err := install(func(file *os.File, data []byte) error {
				calls++
				if calls == 1 && filepath.Base(file.Name()) != "easytier-core.exe" || calls == len(setupNames) && filepath.Base(file.Name()) != "build.json" {
					t.Error("core must be written first and build manifest last")
				}
				directoryHandle, err := fixtureOpen(target, windows.FILE_READ_ATTRIBUTES|windows.READ_CONTROL)
				if err != nil {
					t.Error("cannot inspect new directory before first write")
					return err
				}
				directory := os.NewFile(uintptr(directoryHandle), target)
				for _, object := range []*os.File{directory, file} {
					sd, err := windows.GetSecurityInfo(windows.Handle(object.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
					if err != nil || checkDescriptor(sd, true, false) != nil {
						t.Error("new setup object was not protected before first write")
						return errors.Join(errors.New("unsafe creation descriptor"), directory.Close())
					}
					owner, _, ownerErr := sd.Owner()
					administrators, sidErr := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
					if errors.Join(ownerErr, sidErr) != nil || !owner.Equals(administrators) {
						t.Error("new setup object was not owned by Administrators before first write")
						return errors.Join(errors.New("unsafe creation owner"), directory.Close())
					}
					if err := withoutNamedStreams(object, object == directory); err != nil {
						t.Errorf("new setup object contains a named stream: %v", err)
						return errors.Join(err, directory.Close())
					}
				}
				if err := directory.Close(); err != nil {
					return err
				}
				if calls == 1 {
					switch fault {
					case "partial-write":
						written, writeErr := file.Write(data[:1])
						if writeErr != nil || written != 1 {
							t.Errorf("real partial fixture write failed: %d bytes: %v", written, writeErr)
						}
						return errors.New("injected after partial write")
					case "completed-write":
						if err := writeSetupFile(file, data); err != nil {
							t.Errorf("real completed fixture write failed: %v", err)
							return err
						}
						return errors.New("injected after completed write")
					case "postverify":
						data = append([]byte(nil), data...)
						data[0] ^= 1
					}
				}
				if err := writeSetupFile(file, data); err != nil {
					t.Errorf("real postverify fixture write failed: %v", err)
					return err
				}
				return nil
			})
			if err == nil || calls == 0 {
				t.Fatal("install did not reach injected failure")
			}
			if fault == "postverify" {
				if calls != len(setupNames) || !strings.Contains(err.Error(), "payload file digest differs from build manifest") {
					t.Fatalf("all embedded writes must complete before actual corrupt-payload verification fails: writes=%d: %v", calls, err)
				}
			} else if calls != 1 {
				t.Fatalf("install continued after an injected write failure: %d writes", calls)
			}
			if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("failed install did not completely roll back: %v", err)
			}
		})
	}
	for _, kind := range []string{"owned", "unknown", "missing-identity", "replaced-identity", "readonly", "file-ADS", "directory-ADS"} {
		t.Run("rollback-"+kind, func(t *testing.T) {
			f := newNativeFixture(t)
			f.directory(target, fixtureSDDL)
			f.file(core, fixtureSDDL, strings.NewReader("partial owned payload\n"))
			created := []setupObject{{path: target, identity: f.objects[0].identity}, {path: core, identity: f.objects[1].identity}}
			sentinel := fixtureSibling(t, programFiles)
			f.file(sentinel, fixtureSDDL, strings.NewReader("independent sentinel\n"))
			var stream string
			switch kind {
			case "unknown":
				f.file(filepath.Join(target, "unknown.txt"), fixtureSDDL, strings.NewReader("unknown data\n"))
			case "missing-identity":
				created[1].identity = nil
			case "replaced-identity":
				f.removePath(core)
				f.file(core, fixtureSDDL, strings.NewReader("replacement data\n"))
			case "readonly":
				setupReadonly(t, core)
			case "file-ADS":
				stream = setupNamedStream(t, core, "owned")
			case "directory-ADS":
				stream = setupNamedStream(t, target, "owned")
			}
			before := setupSnapshot(t, target)
			ancestors, fixedTarget, err := openAncestors()
			if err != nil || fixedTarget != target {
				t.Fatal("cannot retain fixed rollback ancestors")
			}
			err = rollbackCreated(ancestors, fixedTarget, created)
			if closeErr := ancestors.Close(); closeErr != nil {
				t.Fatalf("cannot close rollback ancestors: %v", closeErr)
			}
			if kind == "owned" {
				if err != nil {
					t.Fatalf("exact partial payload rollback rejected: %v", err)
				}
				for _, object := range f.objects[:2] {
					object.active = false
				}
				if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("successful rollback retained product directory")
				}
			} else {
				if err == nil {
					t.Fatal("rollback accepted unknown or changed identity")
				}
				checkSetupSnapshot(t, target, before)
			}
			if stream != "" {
				data, err := os.ReadFile(stream)
				if err != nil || string(data) != "owned stream fixture\n" {
					t.Fatal("rejected rollback lost named stream bytes")
				}
			}
			data, err := os.ReadFile(sentinel)
			if err != nil || string(data) != "independent sentinel\n" {
				t.Fatal("rollback changed independent sentinel")
			}
		})
	}
}
