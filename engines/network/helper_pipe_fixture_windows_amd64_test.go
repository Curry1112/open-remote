//go:build network_setup

package network

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"runtime"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func helperPipeFixtureSuffix(t *testing.T) string {
	t.Helper()
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		t.Fatal("fixture pipe nonce failed")
	}
	return hex.EncodeToString(nonce[:])
}

func helperPipeFixture(t *testing.T, name string) {
	t.Helper()
	suffix := helperPipeFixtureSuffix(t)
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(os.Getpid()))
	if err != nil {
		t.Fatal("fixture cannot open its real process handle")
	}
	t.Cleanup(func() {
		if windows.CloseHandle(process) != nil {
			t.Error("fixture process handle cleanup failed")
		}
	})
	identity, err := helperProcessIdentity(process)
	if err != nil {
		t.Fatal("fixture pipe identity failed")
	}
	pipeName, err := windows.UTF16PtrFromString(`\\.\pipe\OpenRemote.Helper.v1.` + suffix)
	if err != nil {
		t.Fatal("fixture pipe name failed")
	}
	sd, err := windows.SecurityDescriptorFromString(helperPipeSDDL(identity.logonSID))
	if err != nil {
		t.Fatal("fixture pipe descriptor failed")
	}
	firstInstance, maxInstances := true, uint32(1)
	if name == "pipe-name-squatted" {
		firstInstance, maxInstances = false, 2
	}
	handle := helperPipeFixtureCreate(t, pipeName, sd, firstInstance, maxInstances)
	rawOwned := true
	t.Cleanup(func() {
		if rawOwned && windows.CloseHandle(handle) != nil {
			t.Error("fixture raw pipe cleanup failed")
		}
	})
	connect := func() (*os.File, *os.File) {
		deadline := time.Now().Add(5 * time.Second)
		connected := make(chan error, 1)
		go func() { connected <- helperPipeConnect(handle, process, deadline) }()
		client, openErr := openHelperPipe(suffix, process, deadline)
		if openErr != nil {
			connectErr := <-connected
			t.Fatalf("fixture pipe client failed: %v; server connect failed: %v", openErr, connectErr)
		}
		t.Cleanup(func() {
			if err := client.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
				t.Error("fixture client cleanup failed")
			}
		})
		if connectErr := <-connected; connectErr != nil {
			t.Fatalf("fixture pipe connect failed: %v", connectErr)
		}
		server, wrapErr := helperPipeFile(handle, deadline)
		rawOwned = false
		if wrapErr != nil {
			t.Fatal("fixture pipe IOCP failed")
		}
		t.Cleanup(func() {
			if err := server.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
				t.Error("fixture server cleanup failed")
			}
		})
		return server, client
	}
	switch name {
	case "pipe-name-squatted":
		file, err := createHelperPipe(suffix, identity.logonSID, process, time.Now().Add(time.Second))
		if file != nil {
			_ = file.Close()
			t.Fatal("fixture occupied pipe name was reused")
		}
		if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			t.Fatalf("fixture first-instance rejection failed: %v", err)
		}
	case "pipe-second-instance-denied":
		attributes := windows.SecurityAttributes{
			Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
			SecurityDescriptor: sd,
		}
		second, err := windows.CreateNamedPipe(pipeName, windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED,
			windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
			1, 260, 260, 0, &attributes)
		runtime.KeepAlive(sd)
		if err == nil {
			_ = windows.CloseHandle(second)
			t.Fatal("fixture created a second pipe instance")
		}
		if err != windows.ERROR_PIPE_BUSY {
			t.Fatal("fixture single-instance rejection failed")
		}
	case "overlapped-deadline":
		server, client := connect()
		if err := server.SetDeadline(time.Now().Add(100 * time.Millisecond)); err != nil {
			t.Fatal("fixture pipe deadline unavailable")
		}
		read := make(chan error, 1)
		go func() {
			var value [1]byte
			_, err := server.Read(value[:])
			read <- err
		}()
		select {
		case err := <-read:
			if !errors.Is(err, os.ErrDeadlineExceeded) {
				t.Fatal("fixture pipe read did not time out")
			}
		case <-time.After(2 * time.Second):
			_ = client.Close()
			_ = server.Close()
			<-read
			t.Fatal("fixture pipe deadline did not interrupt read")
		}
	case "connect-cancel-drained":
		if err := helperPipeConnect(handle, process, time.Now().Add(100*time.Millisecond)); !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("fixture pending connect did not time out: %v", err)
		}
		if err := windows.CancelIoEx(handle, nil); err != windows.ERROR_NOT_FOUND {
			t.Fatal("fixture connect still had outstanding I/O")
		}
		if err := windows.DisconnectNamedPipe(handle); err != nil && err != windows.ERROR_PIPE_NOT_CONNECTED {
			t.Fatal("fixture cancelled pipe did not reset")
		}
		server, client := connect()
		if written, err := client.Write([]byte{1}); err != nil || written != 1 {
			t.Fatal("fixture reconnected pipe write failed")
		}
		var value [1]byte
		if read, err := server.Read(value[:]); err != nil || read != 1 || value[0] != 1 {
			t.Fatal("fixture cancelled pipe did not reconnect")
		}
	case "read-close-cancels":
		server, _ := connect()
		started := make(chan struct{})
		read := make(chan error, 1)
		go func() {
			var value [1]byte
			close(started)
			_, err := server.Read(value[:])
			read <- err
		}()
		<-started
		select {
		case <-read:
			t.Fatal("fixture read did not remain pending")
		case <-time.After(50 * time.Millisecond):
		}
		began := time.Now()
		closeErr := server.Close()
		readErr := <-read
		if closeErr != nil || !errors.Is(readErr, os.ErrClosed) || time.Since(began) >= 2*time.Second {
			t.Fatal("fixture close did not cancel and join read")
		}
	default:
		t.Fatal("unknown helper pipe fixture")
	}
}

func helperPipeFixtureCreate(t *testing.T, name *uint16, sd *windows.SECURITY_DESCRIPTOR, firstInstance bool, maxInstances uint32) windows.Handle {
	t.Helper()
	attributes := windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: sd,
	}
	openMode := uint32(windows.PIPE_ACCESS_DUPLEX | windows.FILE_FLAG_OVERLAPPED)
	if firstInstance {
		openMode |= windows.FILE_FLAG_FIRST_PIPE_INSTANCE
	}
	handle, err := windows.CreateNamedPipe(name, openMode,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		maxInstances, 260, 260, 0, &attributes)
	runtime.KeepAlive(sd)
	if err != nil {
		t.Fatal("fixture pipe creation failed")
	}
	return handle
}
