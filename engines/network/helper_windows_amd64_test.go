//go:build network_setup

package network

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestHelperFixture(t *testing.T) {
	programFiles, target, source := fixtureGuard(t)
	f := &helperFixtureSuite{programFiles: programFiles, target: target}
	t.Run("command-arguments", func(t *testing.T) {
		suffix := "0123456789abcdef0123456789abcdef"
		invalid := [][]string{nil, {"unknown"}, {"probe-v1", "extra"}, {"hello-v1", "1", suffix}, {"hello-v1", "1", suffix, "1", "extra"}}
		for _, created := range []string{"", "0", "00", "01", "+1", "-1", "18446744073709551616", " 1", "1 ", "0x1", "1e3", "１"} {
			invalid = append(invalid, []string{"hello-v1", "1", suffix, created})
		}
		for _, args := range invalid {
			var stdout, stderr bytes.Buffer
			if HelperMain(args, &stdout, &stderr) == 0 || stdout.Len() != 0 || stderr.String() != "helper: usage\n" {
				t.Fatal("invalid command did not fail with the fixed usage category")
			}
			if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("invalid command accessed the fixed target")
			}
		}
	})
	t.Run("probe-missing-helper", func(t *testing.T) {
		objects := newNativeFixture(t)
		objects.install(target, source)
		payload, err := OpenInstalled()
		if err != nil {
			t.Fatal("the three-artifact control payload did not validate")
		}
		file, helperErr := installedHelper(payload)
		closeErr := payload.Close()
		if helperErr == nil || file != nil || closeErr != nil {
			t.Fatal("a payload without the fixed helper was accepted")
		}
	})
	if err := Install(); err != nil {
		t.Fatal("cannot install the current protected helper fixture")
	}
	installed := true
	t.Cleanup(func() {
		if installed {
			if err := Uninstall(); err != nil {
				t.Error("the installation changed; preserving it instead of forcing cleanup")
			}
		}
	})
	objects := newNativeFixture(t)
	sentinel := fixtureSibling(t, programFiles)
	objects.file(sentinel, fixtureSDDL, strings.NewReader("unrelated helper fixture sentinel\n"))
	medium := helperFixtureRestrictedToken(t, false)
	low := helperFixtureRestrictedToken(t, true)
	t.Run("protected-probe-roundtrip", func(t *testing.T) {
		input, writer, err := os.Pipe()
		if err != nil {
			t.Fatal("cannot create the untouched probe input")
		}
		defer input.Close()
		defer writer.Close()
		command := exec.Command(filepath.Join(target, "network-helper.exe"), "probe-v1")
		command.Stdin = input
		process := f.start(t, command)
		if _, err := helperProcessCreated(process.process); err != nil {
			t.Fatal("cannot query the real probe creation FILETIME")
		}
		process.wait(t, true)
		if process.stdout.String() != "{\"version\":1,\"outcome\":\"authenticated\"}\n" || process.stderr.Len() != 0 {
			t.Fatal("the protected probe did not complete the exact authenticated outcome")
		}
	})
	t.Run("probe-image-not-fixed", func(t *testing.T) {
		command := exec.Command(filepath.Join(os.Getenv("GITHUB_WORKSPACE"), "local", "network-helper.exe"), "probe-v1")
		process := f.start(t, command)
		process.wait(t, false)
		if process.stdout.String() != "{\"version\":1,\"outcome\":\"deployment-unavailable\"}\n" || process.stderr.Len() != 0 {
			t.Fatal("writable staging helper did not return the fixed unavailable result")
		}
	})
	t.Run("ordinary-helper-denied", func(t *testing.T) {
		suffix := f.suffix(t)
		created, err := helperProcessCreated(windows.CurrentProcess())
		if err != nil {
			t.Fatal("cannot query the real parent creation time")
		}
		command := exec.Command(filepath.Join(target, "network-helper.exe"), "hello-v1", strconv.FormatUint(uint64(os.Getpid()), 10), suffix, strconv.FormatUint(created, 10))
		command.SysProcAttr = &syscall.SysProcAttr{Token: syscall.Token(medium), HideWindow: true}
		process := f.start(t, command)
		process.wait(t, false)
		var exitCode uint32
		if windows.GetExitCodeProcess(process.process, &exitCode) != nil || exitCode != 1 || process.stdout.Len() != 0 || process.stderr.String() != "helper: denied\n" {
			t.Fatal("the real medium helper role did not return its fixed denial before creating a pipe")
		}
		helperFixtureNoPipe(t, suffix)
	})
	t.Run("foreign-account-denied", func(t *testing.T) {
		broker := f.foreign(t)
		suffix := f.suffix(t)
		process := f.hello(t, broker, suffix, nil)
		helperFixtureDenied(t, process, false)
		if helperProcessLive(broker) != nil {
			t.Fatal("the distinct-account control process did not remain alive")
		}
		helperFixtureNoPipe(t, suffix)
	})
	t.Run("broker-creation-mismatch", func(t *testing.T) {
		created, err := helperProcessCreated(windows.CurrentProcess())
		if err != nil {
			t.Fatal("cannot query the live broker creation time")
		}
		wrong := created ^ 1
		if wrong == 0 {
			wrong = 2
		}
		suffix := f.suffix(t)
		process := f.hello(t, windows.CurrentProcess(), suffix, &wrong)
		helperFixtureDenied(t, process, false)
		if helperProcessLive(windows.CurrentProcess()) != nil {
			t.Fatal("the real broker control process did not remain alive")
		}
		helperFixtureNoPipe(t, suffix)
	})
	t.Run("restricted-medium-no-create-instance", func(t *testing.T) {
		broker := f.child(t, medium)
		helperFixtureCheckRestricted(t, broker.process, false)
		identity, err := helperProcessIdentity(broker.process)
		if err != nil {
			t.Fatal("cannot query the fixture broker logon identity")
		}
		suffix := f.suffix(t)
		name, err := windows.UTF16PtrFromString(`\\.\pipe\OpenRemote.Helper.v1.` + suffix)
		if err != nil {
			t.Fatal("fixture pipe name failed")
		}
		sd, err := windows.SecurityDescriptorFromString(helperPipeSDDL(identity.logonSID))
		if err != nil {
			t.Fatal("fixture pipe descriptor failed")
		}
		existing := helperPipeFixtureCreate(t, name, sd, false, 2)
		t.Cleanup(func() {
			if err := windows.CloseHandle(existing); err != nil {
				t.Error("fixture pipe handle cleanup failed")
			}
		})
		broker.send(t, helperFixtureRequest{Action: "create-instance", Suffix: suffix})
		reply := broker.reply(t)
		if reply.OK || !reply.Denied || reply.Code != uint32(windows.ERROR_ACCESS_DENIED) {
			t.Fatalf("restricted medium child did not receive access denied creating a second pipe instance: %+v", reply)
		}
		broker.stop(t)
	})
	t.Run("wrong-client-pid", func(t *testing.T) {
		suffix := f.suffix(t)
		process := f.hello(t, windows.CurrentProcess(), suffix, nil)
		child := f.child(t, 0)
		child.send(t, helperFixtureRequest{Action: "pipe", Mode: "wrong-client", Suffix: suffix, Handle: child.helperHandle(t, process.process)})
		if !child.reply(t).OK {
			t.Fatal("the different real client was not rejected before authentication")
		}
		helperFixtureDenied(t, process, false)
		child.stop(t)
	})
	t.Run("wrong-server-pid", func(t *testing.T) {
		expected := f.child(t, 0)
		identity, err := helperProcessIdentity(windows.CurrentProcess())
		if err != nil {
			t.Fatal("cannot query the real broker identity")
		}
		suffix := f.suffix(t)
		broker, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(os.Getpid()))
		if err != nil {
			t.Fatal("cannot open a waitable broker process handle")
		}
		defer windows.CloseHandle(broker)
		serverDone := make(chan error, 1)
		go func() {
			pipe, err := createHelperPipe(suffix, identity.logonSID, broker, time.Now().Add(10*time.Second))
			if err == nil {
				var data [1]byte
				_, err = pipe.Read(data[:])
				err = errors.Join(err, pipe.Close())
			}
			serverDone <- err
		}()
		joined := false
		t.Cleanup(func() {
			if !joined {
				t.Logf("wrong-server fixture stopped before the expected join: %v", <-serverDone)
			}
		})
		err = exchangeHelper(expected.process, suffix, time.Now().Add(10*time.Second))
		if !errors.Is(err, errHelperPeer) {
			t.Fatalf("wrong server PID did not return the required peer rejection: %v", err)
		}
		expected.stop(t)
		serverErr := <-serverDone
		joined = true
		if !errors.Is(serverErr, io.EOF) {
			t.Fatal("wrong server received data before peer authentication")
		}
	})
	for _, name := range []string{"pipe-name-squatted", "pipe-second-instance-denied", "overlapped-deadline", "connect-cancel-drained", "read-close-cancels"} {
		t.Run(name, func(t *testing.T) { helperPipeFixture(t, name) })
	}
	for _, name := range []string{"wrong-state-frame", "truncated-frame"} {
		t.Run(name, func(t *testing.T) {
			suffix := f.suffix(t)
			process := f.hello(t, windows.CurrentProcess(), suffix, nil)
			pipe := helperFixtureOpen(t, suffix, process.process)
			var err error
			if name == "wrong-state-frame" {
				err = writeHelperFrame(pipe, helperExit)
			} else {
				_, err = pipe.Write([]byte{20, 0, 0, 0, '{'})
			}
			if errors.Join(err, pipe.Close()) != nil {
				t.Fatal("cannot deliver the real malformed pipe frame")
			}
			helperFixtureDenied(t, process, false)
		})
	}
	t.Run("connect-timeout", func(t *testing.T) {
		start := time.Now()
		process := f.hello(t, windows.CurrentProcess(), f.suffix(t), nil)
		helperFixtureDenied(t, process, true)
		helperFixturePhaseTime(t, start, 9*time.Second, 14*time.Second)
	})
	t.Run("exchange-timeout", func(t *testing.T) {
		suffix := f.suffix(t)
		process := f.hello(t, windows.CurrentProcess(), suffix, nil)
		pipe := helperFixtureOpen(t, suffix, process.process)
		defer pipe.Close()
		start := time.Now()
		helperFixtureDenied(t, process, true)
		helperFixturePhaseTime(t, start, 9*time.Second, 14*time.Second)
	})
	t.Run("fragmented-deadline", func(t *testing.T) {
		suffix := f.suffix(t)
		process := f.hello(t, windows.CurrentProcess(), suffix, nil)
		pipe := helperFixtureOpen(t, suffix, process.process)
		defer pipe.Close()
		if pipe.SetWriteDeadline(time.Now().Add(12*time.Second)) != nil {
			t.Fatal("cannot set the fragment writer deadline")
		}
		hello := `{"version":1,"action":"hello"}`
		body := []byte(hello + strings.Repeat(" ", helperBodyLimit-len(hello)))
		wire := make([]byte, 4+len(body))
		binary.LittleEndian.PutUint32(wire, uint32(len(body)))
		copy(wire[4:], body)
		start := time.Now()
		failed := false
		for index := 0; index < 46; index++ {
			if _, err := pipe.Write(wire[index : index+1]); err != nil {
				failed = true
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
		if !failed {
			t.Fatal("fragment traffic extended the real exchange deadline")
		}
		helperFixtureDenied(t, process, true)
		helperFixturePhaseTime(t, start, 9*time.Second, 14*time.Second)
	})
	for _, name := range []string{"broker-exit-before-connect", "broker-exit-during-exchange"} {
		t.Run(name, func(t *testing.T) {
			broker := f.child(t, 0)
			suffix := f.suffix(t)
			process := f.hello(t, broker.process, suffix, nil)
			if name == "broker-exit-during-exchange" {
				broker.send(t, helperFixtureRequest{Action: "pipe", Mode: "hold", Suffix: suffix, Handle: broker.helperHandle(t, process.process)})
				if !broker.reply(t).OK {
					t.Fatal("broker did not establish the real pending exchange")
				}
				time.Sleep(100 * time.Millisecond)
			} else {
				helperFixtureWaitPipe(t, suffix)
			}
			broker.stop(t)
			start := time.Now()
			helperFixtureDenied(t, process, false)
			helperFixturePhaseTime(t, start, 0, 3*time.Second)
			helperFixtureNoPipe(t, suffix)
		})
	}
	for _, name := range []string{"helper-abnormal-exit", "helper-exit-timeout"} {
		t.Run(name, func(t *testing.T) {
			broker := f.child(t, medium)
			helperFixtureCheckRestricted(t, broker.process, false)
			peer := f.child(t, 0)
			pid, err := windows.GetProcessId(broker.process)
			created, createdErr := helperProcessCreated(broker.process)
			if errors.Join(err, createdErr) != nil {
				t.Fatal("cannot bind the actual restricted broker process")
			}
			mode := "abnormal"
			if name == "helper-exit-timeout" {
				mode = "hung"
			}
			suffix := f.suffix(t)
			peer.send(t, helperFixtureRequest{Action: "server", Mode: mode, Suffix: suffix, BrokerPID: pid, BrokerCreated: created})
			if !peer.reply(t).OK {
				t.Fatal("the private high helper did not bind its real broker")
			}
			broker.send(t, helperFixtureRequest{Action: "exchange", Suffix: suffix, Handle: broker.helperHandle(t, peer.process)})
			reply := broker.reply(t)
			if reply.OK || reply.Timeout != (mode == "hung") {
				t.Fatal("helper failure was converted into authenticated success or the wrong failure category")
			}
			if mode == "hung" {
				if !peer.reply(t).OK || reply.Elapsed < 4500 || reply.Elapsed > 8000 || helperProcessLive(peer.process) != nil {
					t.Fatal("the hung helper was not left alive after one bounded exit observation")
				}
				peer.terminate(t)
			}
			peer.wait(t, false)
			broker.stop(t)
		})
	}
	t.Run("restricted-medium-identity", func(t *testing.T) {
		child := f.child(t, medium)
		helperFixtureCheckRestricted(t, child.process, false)
		child.stop(t)
	})
	t.Run("restricted-medium-roundtrip", func(t *testing.T) {
		broker := f.child(t, medium)
		helperFixtureCheckRestricted(t, broker.process, false)
		suffix := f.suffix(t)
		process := f.hello(t, broker.process, suffix, nil)
		broker.send(t, helperFixtureRequest{Action: "exchange", Suffix: suffix, Handle: broker.helperHandle(t, process.process)})
		if !broker.reply(t).OK {
			t.Fatal("restricted medium production exchange failed")
		}
		process.wait(t, true)
		if process.stdout.Len() != 0 || process.stderr.Len() != 0 {
			t.Fatal("administrator helper emitted unexpected output")
		}
		broker.stop(t)
	})
	for _, boundary := range []struct {
		name   string
		access uint32
		low    bool
	}{
		{"restricted-medium-no-write-dac", windows.WRITE_DAC, false},
		{"restricted-medium-no-write-owner", windows.WRITE_OWNER, false},
		{"low-integrity-write-denied", helperPipeAccess, true},
	} {
		t.Run(boundary.name, func(t *testing.T) {
			token := medium
			if boundary.low {
				token = low
			}
			broker := f.child(t, token)
			helperFixtureCheckRestricted(t, broker.process, boundary.low)
			suffix := f.suffix(t)
			process := f.hello(t, broker.process, suffix, nil)
			helperFixtureWaitPipe(t, suffix)
			broker.send(t, helperFixtureRequest{Action: "access", Suffix: suffix, Access: boundary.access})
			reply := broker.reply(t)
			if reply.OK || !reply.Denied {
				t.Fatalf("the actual restricted child was not explicitly denied the forbidden access: %+v", reply)
			}
			broker.stop(t)
			helperFixtureDenied(t, process, false)
		})
	}
	t.Run("restricted-medium-owner-rights", func(t *testing.T) { f.ownerRights(t, medium) })
	t.Run("exact-cleanup", func(t *testing.T) {
		for index, process := range f.processes {
			if !process.closed {
				state, err := windows.WaitForSingleObject(process.process, 0)
				t.Fatalf("owned fixture process %d or retained handle escaped its subtest cleanup: state=%d err=%v", index, state, err)
			}
		}
		for _, suffix := range f.suffixes {
			helperFixtureNoPipe(t, suffix)
		}
		before, err := os.ReadFile(sentinel)
		if err != nil || string(before) != "unrelated helper fixture sentinel\n" {
			t.Fatal("the unrelated fixture sentinel was changed")
		}
		if err := Uninstall(); err != nil {
			t.Fatal("the exact current installation could not be uninstalled")
		}
		installed = false
		if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("the protected fixture installation remains")
		}
		after, err := os.ReadFile(sentinel)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatal("exact uninstall changed the unrelated fixture sentinel")
		}
	})
}

func (f *helperFixtureSuite) hello(t *testing.T, broker windows.Handle, suffix string, override *uint64) *helperFixtureProcess {
	t.Helper()
	pid, err := windows.GetProcessId(broker)
	created, createdErr := helperProcessCreated(broker)
	if errors.Join(err, createdErr) != nil || helperProcessLive(broker) != nil {
		t.Fatal("cannot bind the live broker process and raw creation time")
	}
	if override != nil {
		created = *override
	}
	return f.start(t, exec.Command(filepath.Join(f.target, "network-helper.exe"), "hello-v1", strconv.FormatUint(uint64(pid), 10), suffix, strconv.FormatUint(created, 10)))
}

func helperFixtureDenied(t *testing.T, process *helperFixtureProcess, timeout bool) {
	t.Helper()
	process.wait(t, false)
	want := "helper: denied\n"
	if timeout {
		want = "helper: timeout\n"
	}
	if process.stdout.Len() != 0 || process.stderr.String() != want {
		t.Fatal("the helper did not return its exact fixed failure category")
	}
}

func helperFixtureOpen(t *testing.T, suffix string, process windows.Handle) *os.File {
	t.Helper()
	pipe, err := openHelperPipe(suffix, process, time.Now().Add(10*time.Second))
	if err != nil {
		t.Fatal("cannot establish the real fixture pipe")
	}
	t.Cleanup(func() { _ = pipe.Close() })
	return pipe
}

func helperFixtureWaitPipe(t *testing.T, suffix string) {
	t.Helper()
	waitPipe := windows.NewLazySystemDLL("kernel32.dll").NewProc("WaitNamedPipeW")
	name := fixturePointer(t, `\\.\pipe\OpenRemote.Helper.v1.`+suffix)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		result, _, err := waitPipe.Call(uintptr(unsafe.Pointer(name)), 10)
		if uint32(result) != 0 {
			return
		}
		if err != windows.ERROR_FILE_NOT_FOUND && err != windows.ERROR_SEM_TIMEOUT {
			t.Fatal("the expected private pipe was not available")
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the expected private pipe did not appear")
}

func helperFixtureNoPipe(t *testing.T, suffix string) {
	t.Helper()
	waitPipe := windows.NewLazySystemDLL("kernel32.dll").NewProc("WaitNamedPipeW")
	result, _, err := waitPipe.Call(uintptr(unsafe.Pointer(fixturePointer(t, `\\.\pipe\OpenRemote.Helper.v1.`+suffix))), 1)
	if uint32(result) != 0 || err != windows.ERROR_FILE_NOT_FOUND {
		t.Fatal("an owned fixture pipe still exists")
	}
}

func helperFixturePhaseTime(t *testing.T, start time.Time, minimum, maximum time.Duration) {
	t.Helper()
	elapsed := time.Since(start)
	if elapsed < minimum || elapsed > maximum {
		t.Fatal("the real phase did not preserve its absolute time budget")
	}
}

func (f *helperFixtureSuite) ownerRights(t *testing.T, token windows.Token) {
	t.Helper()
	broker := f.child(t, token)
	helperFixtureCheckRestricted(t, broker.process, false)
	identity, err := helperProcessIdentity(broker.process)
	if err != nil {
		t.Fatal("cannot inspect the owner-rights child identity")
	}
	suffix := f.suffix(t)
	type pipeResult struct {
		pipe *os.File
		err  error
	}
	ready := make(chan pipeResult, 1)
	go func() {
		pipe, err := createHelperPipe(suffix, identity.logonSID, broker.process, time.Now().Add(10*time.Second))
		ready <- pipeResult{pipe, err}
	}()
	var result pipeResult
	received := false
	defer func() {
		if !received {
			result = <-ready
		}
		if result.pipe != nil {
			if err := result.pipe.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
				t.Error("cannot close the production owner-rights control pipe")
			}
		}
	}()
	helperFixtureWaitPipe(t, suffix)
	broker.send(t, helperFixtureRequest{Action: "access", Suffix: suffix, Access: helperPipeAccess})
	if !broker.reply(t).OK {
		t.Fatal("the actual medium child could not open the exact production access mask")
	}
	result = <-ready
	received = true
	if result.err != nil {
		t.Fatal("cannot retain the production owner-rights control pipe")
	}
	raw, err := result.pipe.SyscallConn()
	if err != nil {
		t.Fatal("cannot query the actual production pipe descriptor")
	}
	var sd *windows.SECURITY_DESCRIPTOR
	var queryErr error
	err = raw.Control(func(handle uintptr) {
		sd, queryErr = windows.GetSecurityInfo(windows.Handle(handle), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	})
	if errors.Join(err, queryErr) != nil {
		t.Fatal("cannot inspect the actual production pipe owner")
	}
	owner, _, ownerErr := sd.Owner()
	administrators, sidErr := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if errors.Join(ownerErr, sidErr) != nil || !owner.Equals(administrators) || !strings.Contains(sd.String(), "(A;;RC;;;OW)") {
		t.Fatal("the actual production pipe lacks the BA owner and narrow owner-rights ACE")
	}
	owned := newNativeFixture(t)
	directory := fixtureSibling(t, f.programFiles)
	owned.directory(directory, fixtureSDDL)
	withOW := strings.Replace(helperPipeSDDL(identity.logonSID), "O:BA", "O:"+identity.userSID, 1)
	withoutOW := strings.Replace(withOW, "(A;;RC;;;OW)", "", 1)
	for _, item := range []struct {
		name string
		sddl string
		deny bool
	}{{"without-owner-rights", withoutOW, false}, {"with-owner-rights", withOW, true}} {
		path := filepath.Join(directory, item.name+".txt")
		owned.file(path, item.sddl, strings.NewReader("owned owner-rights control\n"))
		handle, err := fixtureOpen(path, windows.READ_CONTROL)
		if err != nil {
			t.Fatal("cannot inspect the created owner-rights file")
		}
		actual, sdErr := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.LABEL_SECURITY_INFORMATION)
		closeErr := windows.CloseHandle(handle)
		if errors.Join(sdErr, closeErr) != nil || !strings.Contains(actual.String(), "(ML;;NW;;;ME)") {
			t.Fatal("the owner-rights controls do not have the required medium label")
		}
		actualOwner, _, ownerErr := actual.Owner()
		if ownerErr != nil || actualOwner.String() != identity.userSID {
			t.Fatal("the owner-rights control is not owned by the same medium user")
		}
		broker.send(t, helperFixtureRequest{Action: "owner", Path: path, Access: windows.READ_CONTROL | windows.WRITE_DAC, SDDL: item.sddl})
		reply := broker.reply(t)
		if reply.OK == item.deny || reply.Denied != item.deny {
			t.Fatal("the real medium owner-rights control did not enforce the expected WRITE_DAC difference")
		}
	}
	broker.stop(t)
}
