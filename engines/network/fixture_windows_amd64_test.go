package network

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// Run before the Rust build so fixture API failures retain their native status.
func TestFixtureDescriptor(t *testing.T) {
	if os.Getenv("GITHUB_ACTIONS") != "true" || os.Getenv("RUNNER_ENVIRONMENT") != "github-hosted" || os.Getenv("RUNNER_OS") != "Windows" || os.Getenv("OPEN_REMOTE_NETWORK_VM_TEST") != "1" {
		t.Fatal("native fixture requires an explicitly enabled disposable hosted Windows runner")
	}
	root := os.Getenv("RUNNER_TEMP")
	if !filepath.IsAbs(root) {
		t.Fatal("native fixture requires an absolute runner temporary directory")
	}
	f := newNativeFixture(t)
	directory := fixtureSibling(t, root)
	f.directory(directory, fixtureSDDL)
	path := filepath.Join(directory, "descriptor.txt")
	f.file(path, fixtureSDDL, strings.NewReader("fixture descriptor probe\n"))
	f.descriptor(path, fixtureSDDL+"(A;;FW;;;BU)")
	handle, err := fixtureOpen(path, windows.READ_CONTROL)
	if err != nil {
		t.Fatalf("cannot read mutated fixture descriptor: %v", err)
	}
	defer windows.CloseHandle(handle)
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatalf("cannot query mutated fixture descriptor: %v", err)
	}
	if checkDescriptor(sd, true, false) == nil {
		t.Fatal("fixture descriptor mutation did not create an untrusted writable file")
	}
}
