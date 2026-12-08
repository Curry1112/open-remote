//go:build network_setup

package network

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const helperFixtureRole = "OPEN_REMOTE_HELPER_FIXTURE_ROLE"

type helperFixtureRequest struct {
	Action        string
	Suffix        string
	Handle        uint64
	Access        uint32
	Path          string
	SDDL          string
	Mode          string
	BrokerPID     uint32
	BrokerCreated uint64
}

type helperFixtureReply struct {
	OK      bool
	Denied  bool
	Timeout bool
	Elapsed int64
	Code    uint32
}

type helperFixtureProcess struct {
	process windows.Handle
	done    chan struct{}
	waitErr error
	stdout  bytes.Buffer
	stderr  bytes.Buffer
	closed  bool
}

type helperFixtureChild struct {
	*helperFixtureProcess
	encoder  *json.Encoder
	replies  chan helperFixtureReply
	readDone chan struct{}
}

type helperFixtureSuite struct {
	programFiles string
	target       string
	processes    []*helperFixtureProcess
	suffixes     []string
}

func (f *helperFixtureSuite) suffix(t *testing.T) string {
	t.Helper()
	name := filepath.Base(fixtureSibling(t, f.programFiles))
	suffix := name[len("Open Remote Network test-"):]
	f.suffixes = append(f.suffixes, suffix)
	return suffix
}

func (f *helperFixtureSuite) start(t *testing.T, command *exec.Cmd) *helperFixtureProcess {
	t.Helper()
	p := &helperFixtureProcess{done: make(chan struct{})}
	command.Stdout, command.Stderr = &p.stdout, &p.stderr
	if err := command.Start(); err != nil {
		t.Fatalf("cannot create the required fixture process: %v", err)
	}
	var copyErr error
	err := command.Process.WithHandle(func(handle uintptr) {
		copyErr = windows.DuplicateHandle(windows.CurrentProcess(), windows.Handle(handle), windows.CurrentProcess(), &p.process,
			windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE|windows.PROCESS_TERMINATE|windows.PROCESS_DUP_HANDLE, false, 0)
	})
	if err := errors.Join(err, copyErr); err != nil {
		_ = command.Process.Kill()
		_ = command.Wait()
		t.Fatalf("cannot retain the created fixture process object: %v", err)
	}
	f.processes = append(f.processes, p)
	go func() {
		p.waitErr = command.Wait()
		close(p.done)
	}()
	t.Cleanup(func() { p.cleanup(t) })
	return p
}

func (p *helperFixtureProcess) wait(t *testing.T, success bool) {
	t.Helper()
	select {
	case <-p.done:
		if (p.waitErr == nil) != success {
			t.Fatalf("fixture process exit did not match the required result: %v", p.waitErr)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("fixture process did not exit within its observation budget")
	}
	state, err := windows.WaitForSingleObject(p.process, 0)
	if err != nil || state != windows.WAIT_OBJECT_0 {
		t.Fatal("the retained fixture process was not observed exited")
	}
}

func (p *helperFixtureProcess) terminate(t *testing.T) {
	t.Helper()
	state, err := windows.WaitForSingleObject(p.process, 0)
	if err != nil {
		t.Fatal("cannot inspect the owned fixture process")
	}
	if state == uint32(windows.WAIT_TIMEOUT) {
		if err := windows.TerminateProcess(p.process, 97); err != nil {
			t.Fatalf("cannot terminate the owned fixture process: %v", err)
		}
	} else if state != windows.WAIT_OBJECT_0 {
		t.Fatal("unexpected owned fixture process wait state")
	}
	select {
	case <-p.done:
	case <-time.After(5 * time.Second):
		t.Fatal("the terminated fixture process was not reaped")
	}
}

func (p *helperFixtureProcess) cleanup(t *testing.T) {
	t.Helper()
	if p.closed {
		return
	}
	p.terminate(t)
	state, err := windows.WaitForSingleObject(p.process, 0)
	if err != nil || state != windows.WAIT_OBJECT_0 {
		t.Error("owned fixture process cleanup did not observe exit")
		return
	}
	if windows.CloseHandle(p.process) != nil {
		t.Error("cannot close the retained fixture process handle")
		return
	}
	p.closed = true
}

func helperFixtureInherited(t *testing.T, file *os.File) windows.Handle {
	t.Helper()
	raw, err := file.SyscallConn()
	if err != nil {
		t.Fatal("cannot retain the private fixture control endpoint")
	}
	var handle windows.Handle
	var setErr error
	err = raw.Control(func(value uintptr) {
		handle = windows.Handle(value)
		setErr = windows.SetHandleInformation(handle, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT)
	})
	if errors.Join(err, setErr) != nil {
		t.Fatal("cannot mark the private fixture control endpoint inheritable")
	}
	return handle
}

func (f *helperFixtureSuite) child(t *testing.T, token windows.Token) *helperFixtureChild {
	t.Helper()
	childInput, input, err := os.Pipe()
	if err != nil {
		t.Fatal("cannot create private fixture input")
	}
	output, childOutput, err := os.Pipe()
	if err != nil {
		_ = childInput.Close()
		_ = input.Close()
		t.Fatal("cannot create private fixture output")
	}
	defer childInput.Close()
	defer childOutput.Close()
	t.Cleanup(func() { _ = input.Close(); _ = output.Close() })
	inHandle, outHandle := helperFixtureInherited(t, childInput), helperFixtureInherited(t, childOutput)
	binary, err := os.Executable()
	if err != nil {
		t.Fatal("cannot locate the current fixture image")
	}
	windowsDirectory, err := windows.GetWindowsDirectory()
	if err != nil {
		t.Fatal("cannot locate the Windows directory")
	}
	command := exec.Command(binary, "-test.run=^TestHelperChildFixture$", "-test.count=1")
	command.Env = []string{
		"SystemRoot=" + windowsDirectory, helperFixtureRole + "=worker",
		"OPEN_REMOTE_HELPER_FIXTURE_INPUT=" + strconv.FormatUint(uint64(inHandle), 10),
		"OPEN_REMOTE_HELPER_FIXTURE_OUTPUT=" + strconv.FormatUint(uint64(outHandle), 10),
	}
	command.SysProcAttr = &syscall.SysProcAttr{
		Token: syscall.Token(token), HideWindow: true,
		AdditionalInheritedHandles: []syscall.Handle{syscall.Handle(inHandle), syscall.Handle(outHandle)},
	}
	child := &helperFixtureChild{
		encoder: json.NewEncoder(input),
		replies: make(chan helperFixtureReply, 8), readDone: make(chan struct{}),
	}
	child.helperFixtureProcess = f.start(t, command)
	go func() {
		defer close(child.readDone)
		defer close(child.replies)
		decoder := json.NewDecoder(output)
		for {
			var reply helperFixtureReply
			if decoder.Decode(&reply) != nil {
				return
			}
			child.replies <- reply
		}
	}()
	t.Cleanup(func() {
		child.helperFixtureProcess.cleanup(t)
		_ = input.Close()
		_ = output.Close()
		select {
		case <-child.readDone:
		case <-time.After(time.Second):
			t.Error("private fixture control reader did not finish")
		}
	})
	if !child.reply(t).OK {
		t.Fatal("fixture child did not reach its controlled entry")
	}
	return child
}

func (p *helperFixtureChild) send(t *testing.T, request helperFixtureRequest) {
	t.Helper()
	if p.encoder.Encode(request) != nil {
		t.Fatal("cannot send the private fixture request")
	}
}

func (p *helperFixtureChild) reply(t *testing.T) helperFixtureReply {
	t.Helper()
	select {
	case reply, ok := <-p.replies:
		if !ok {
			select {
			case <-p.done:
				t.Fatalf("fixture child closed its response before completing the action: exit=%v stdout=%.2048q stderr=%.2048q", p.waitErr, p.stdout.String(), p.stderr.String())
			case <-time.After(time.Second):
				t.Fatal("fixture child closed its response and remained alive after the exit observation budget")
			}
		}
		return reply
	case <-time.After(15 * time.Second):
		t.Fatal("fixture child action exceeded its fixed observation budget")
		return helperFixtureReply{}
	}
}

func (p *helperFixtureChild) stop(t *testing.T) {
	t.Helper()
	p.send(t, helperFixtureRequest{Action: "stop"})
	p.wait(t, true)
}

func (p *helperFixtureChild) helperHandle(t *testing.T, helper windows.Handle) uint64 {
	t.Helper()
	var remote windows.Handle
	if windows.DuplicateHandle(windows.CurrentProcess(), helper, p.process, &remote,
		windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, 0) != nil {
		t.Fatal("cannot transfer the limited helper process handle")
	}
	return uint64(remote)
}

func helperFixtureRestrictedToken(t *testing.T, low bool) windows.Token {
	t.Helper()
	var original windows.Token
	if windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE|windows.TOKEN_ADJUST_DEFAULT|windows.TOKEN_ASSIGN_PRIMARY, &original) != nil {
		t.Fatal("cannot query the fixture source token")
	}
	defer original.Close()
	administrators, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		t.Fatal("cannot identify the administrator SID")
	}
	disabled := windows.SIDAndAttributes{Sid: administrators}
	var token windows.Token
	createRestricted := windows.NewLazySystemDLL("advapi32.dll").NewProc("CreateRestrictedToken")
	result, _, _ := createRestricted.Call(uintptr(original), 1, 1, uintptr(unsafe.Pointer(&disabled)), 0, 0, 0, 0, uintptr(unsafe.Pointer(&token)))
	if uint32(result) == 0 || token == 0 {
		t.Fatal("cannot create the mandatory BA-disabled fixture token")
	}
	t.Cleanup(func() {
		if token.Close() != nil {
			t.Error("cannot close the restricted fixture token")
		}
	})
	rid := "S-1-16-8192"
	if low {
		rid = "S-1-16-4096"
	}
	sid, err := windows.StringToSid(rid)
	if err != nil {
		t.Fatal("cannot construct the fixture integrity SID")
	}
	label := windows.Tokenmandatorylabel{Label: windows.SIDAndAttributes{Sid: sid, Attributes: windows.SE_GROUP_INTEGRITY}}
	if windows.SetTokenInformation(token, windows.TokenIntegrityLevel, (*byte)(unsafe.Pointer(&label)), label.Size()) != nil {
		t.Fatal("cannot set the mandatory fixture integrity level")
	}
	return token
}

func helperFixtureCheckRestricted(t *testing.T, process windows.Handle, low bool) {
	t.Helper()
	expected, err := helperProcessIdentity(windows.CurrentProcess())
	actual, actualErr := helperProcessIdentity(process)
	if errors.Join(err, actualErr) != nil || !sameHelperLogon(expected, actual) || helperProcessLive(process) != nil {
		t.Fatal("restricted child did not preserve the real source logon identity")
	}
	var token windows.Token
	if windows.OpenProcessToken(process, windows.TOKEN_QUERY, &token) != nil {
		t.Fatal("cannot inspect the created restricted child token")
	}
	defer token.Close()
	data, err := helperTokenBuffer(token, windows.TokenIntegrityLevel)
	if err != nil {
		t.Fatal("cannot query the created child integrity level")
	}
	il, err := helperTokenUserSID(data)
	want := "S-1-16-8192"
	if low {
		want = "S-1-16-4096"
	}
	if err != nil || il != want {
		t.Fatal("created child has the wrong integrity level")
	}
	groups, err := token.GetTokenGroups()
	if err != nil {
		t.Fatal("cannot inspect created child group attributes")
	}
	administrators, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		t.Fatal("cannot identify the administrator group")
	}
	found := false
	for _, group := range groups.AllGroups() {
		if group.Sid.Equals(administrators) {
			found = true
			if group.Attributes&windows.SE_GROUP_USE_FOR_DENY_ONLY == 0 || group.Attributes&windows.SE_GROUP_ENABLED != 0 {
				t.Fatal("created child retains an enabled administrator group")
			}
		}
	}
	if !found {
		t.Fatal("created child did not preserve the disabled administrator SID")
	}
	privileges, err := helperTokenBuffer(token, windows.TokenPrivileges)
	const offset = unsafe.Offsetof(windows.Tokenprivileges{}.Privileges)
	if err != nil || len(privileges) < int(offset) {
		t.Fatal("cannot inspect created child privileges")
	}
	count := *(*uint32)(unsafe.Pointer(&privileges[0]))
	if uint64(offset)+uint64(count)*uint64(unsafe.Sizeof(windows.LUIDAndAttributes{})) > uint64(len(privileges)) {
		t.Fatal("created child privilege array is malformed")
	}
	var traverse windows.LUID
	if windows.LookupPrivilegeValue(nil, fixturePointer(t, "SeChangeNotifyPrivilege"), &traverse) != nil {
		t.Fatal("cannot identify the retained traverse privilege")
	}
	if count != 0 {
		for _, privilege := range unsafe.Slice((*windows.LUIDAndAttributes)(unsafe.Pointer(&privileges[offset])), int(count)) {
			if privilege.Attributes&windows.SE_PRIVILEGE_ENABLED != 0 && privilege.Luid != traverse {
				t.Fatal("restricted child retains an unexpected enabled privilege")
			}
		}
	}
}

func (f *helperFixtureSuite) foreign(t *testing.T) windows.Handle {
	t.Helper()
	objects := newNativeFixture(t)
	directory := fixtureSibling(t, f.programFiles)
	objects.directory(directory, fixtureSDDL)
	binary, err := os.Executable()
	if err != nil {
		t.Fatal("cannot locate the current foreign fixture image")
	}
	source, err := os.Open(binary)
	if err != nil {
		t.Fatal("cannot read the current foreign fixture image")
	}
	image := filepath.Join(directory, "foreign.test.exe")
	objects.file(image, fixtureSDDL, source)
	if source.Close() != nil {
		t.Fatal("cannot close the foreign fixture image source")
	}
	windowsDirectory, err := windows.GetWindowsDirectory()
	if err != nil {
		t.Fatal("cannot locate the OS environment root")
	}
	var environment []uint16
	for _, value := range []string{"SystemRoot=" + windowsDirectory, helperFixtureRole + "=foreign-wait"} {
		encoded, err := windows.UTF16FromString(value)
		if err != nil {
			t.Fatal("cannot construct the limited foreign fixture environment")
		}
		environment = append(environment, encoded...)
	}
	environment = append(environment, 0)
	command, err := windows.UTF16FromString(syscall.EscapeArg(image) + " -test.run=^TestHelperChildFixture$ -test.count=1")
	if err != nil {
		t.Fatal("cannot construct the fixed foreign fixture command")
	}
	startup := windows.StartupInfo{Cb: uint32(unsafe.Sizeof(windows.StartupInfo{})), Flags: windows.STARTF_USESHOWWINDOW}
	var process windows.ProcessInformation
	create := windows.NewLazySystemDLL("advapi32.dll").NewProc("CreateProcessWithLogonW")
	result, _, _ := create.Call(
		uintptr(unsafe.Pointer(fixturePointer(t, os.Getenv("OPEN_REMOTE_NETWORK_TEST_USER")))),
		uintptr(unsafe.Pointer(fixturePointer(t, "."))),
		uintptr(unsafe.Pointer(fixturePointer(t, os.Getenv("OPEN_REMOTE_NETWORK_TEST_PASSWORD")))), 0,
		uintptr(unsafe.Pointer(fixturePointer(t, image))), uintptr(unsafe.Pointer(&command[0])), windows.CREATE_UNICODE_ENVIRONMENT,
		uintptr(unsafe.Pointer(&environment[0])), uintptr(unsafe.Pointer(fixturePointer(t, directory))),
		uintptr(unsafe.Pointer(&startup)), uintptr(unsafe.Pointer(&process)))
	if uint32(result) == 0 || process.Process == 0 || process.Thread == 0 {
		t.Fatal("cannot create the mandatory separate-account fixture process")
	}
	t.Cleanup(func() {
		if helperProcessLive(process.Process) == nil && windows.TerminateProcess(process.Process, 98) != nil {
			t.Error("cannot terminate the owned foreign process")
		}
		state, waitErr := windows.WaitForSingleObject(process.Process, 5000)
		if waitErr != nil || state != windows.WAIT_OBJECT_0 {
			t.Error("foreign process cleanup did not observe exit")
		}
		if errors.Join(windows.CloseHandle(process.Thread), windows.CloseHandle(process.Process)) != nil {
			t.Error("cannot close the owned foreign process handles")
		}
	})
	identity, err := helperProcessIdentity(process.Process)
	if err != nil || identity.userSID != os.Getenv("OPEN_REMOTE_NETWORK_TEST_SID") || helperProcessLive(process.Process) != nil {
		t.Fatal("created foreign process has the wrong actual account or is not alive")
	}
	if _, err := helperProcessCreated(process.Process); err != nil {
		t.Fatal("cannot bind the created foreign process creation time")
	}
	return process.Process
}

func TestHelperChildFixture(t *testing.T) {
	role := os.Getenv(helperFixtureRole)
	if role == "" {
		return
	}
	if role == "foreign-wait" {
		time.Sleep(45 * time.Second)
		os.Exit(0)
	}
	if role != "worker" {
		os.Exit(125)
	}
	in, inErr := strconv.ParseUint(os.Getenv("OPEN_REMOTE_HELPER_FIXTURE_INPUT"), 10, 64)
	out, outErr := strconv.ParseUint(os.Getenv("OPEN_REMOTE_HELPER_FIXTURE_OUTPUT"), 10, 64)
	if errors.Join(inErr, outErr) != nil || in == 0 || out == 0 {
		os.Exit(125)
	}
	input, output := os.NewFile(uintptr(in), "fixture-control-in"), os.NewFile(uintptr(out), "fixture-control-out")
	decoder, encoder := json.NewDecoder(input), json.NewEncoder(output)
	if encoder.Encode(helperFixtureReply{OK: true}) != nil {
		os.Exit(125)
	}
	for {
		var request helperFixtureRequest
		if decoder.Decode(&request) != nil {
			os.Exit(125)
		}
		if request.Action == "stop" {
			_ = input.Close()
			_ = output.Close()
			os.Exit(0)
		}
		if request.Action == "server" {
			os.Exit(helperFixtureChildServer(request, encoder))
		}
		start := time.Now()
		var err error
		switch request.Action {
		case "exchange":
			err = exchangeHelper(windows.Handle(request.Handle), request.Suffix, time.Now().Add(10*time.Second))
			err = errors.Join(err, windows.CloseHandle(windows.Handle(request.Handle)))
		case "ordinary":
			err = helperFixtureOrdinary(t, request)
		case "access", "owner":
			name := `\\.\pipe\OpenRemote.Helper.v1.` + request.Suffix
			var share uint32
			if request.Action == "owner" {
				name = request.Path
				share = windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE
			}
			var handle windows.Handle
			handle, err = windows.CreateFile(fixturePointer(t, name), request.Access, share,
				nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED|windows.SECURITY_SQOS_PRESENT|windows.SECURITY_IDENTIFICATION, 0)
			if err == nil {
				if request.Action == "owner" {
					var sd *windows.SECURITY_DESCRIPTOR
					sd, err = windows.SecurityDescriptorFromString(request.SDDL)
					if err == nil {
						var dacl *windows.ACL
						dacl, _, err = sd.DACL()
						if err == nil {
							err = windows.SetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
						}
					}
				}
				err = errors.Join(err, windows.CloseHandle(handle))
			}
		case "create-instance":
			name := `\\.\pipe\OpenRemote.Helper.v1.` + request.Suffix
			var handle windows.Handle
			handle, err = windows.CreateNamedPipe(fixturePointer(t, name), windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED,
				windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
				2, 260, 260, 0, nil)
			if err == nil {
				err = windows.CloseHandle(handle)
			}
		case "pipe":
			var pipe *os.File
			pipe, err = openHelperPipe(request.Suffix, windows.Handle(request.Handle), time.Now().Add(10*time.Second))
			if err == nil {
				if request.Mode == "hold" {
					if encoder.Encode(helperFixtureReply{OK: true}) != nil {
						os.Exit(125)
					}
					var stop helperFixtureRequest
					if decoder.Decode(&stop) != nil || stop.Action != "stop" {
						os.Exit(125)
					}
					if errors.Join(pipe.Close(), windows.CloseHandle(windows.Handle(request.Handle))) != nil {
						os.Exit(125)
					}
					os.Exit(0)
				}
				err = writeHelperFrame(pipe, helperHello)
				if err == nil {
					err = readHelperFrame(pipe, helperAuthenticated)
				}
				closeErr := pipe.Close()
				if err != nil {
					err = closeErr
				} else {
					err = errors.Join(errHelperPeer, closeErr)
				}
			}
			err = errors.Join(err, windows.CloseHandle(windows.Handle(request.Handle)))
		default:
			err = errHelperPeer
		}
		var code syscall.Errno
		errors.As(err, &code)
		if encoder.Encode(helperFixtureReply{OK: err == nil, Denied: errors.Is(err, windows.ERROR_ACCESS_DENIED), Timeout: errors.Is(err, os.ErrDeadlineExceeded), Elapsed: time.Since(start).Milliseconds(), Code: uint32(code)}) != nil {
			os.Exit(125)
		}
	}
}

func helperFixtureOrdinary(t *testing.T, request helperFixtureRequest) error {
	if err := effectiveAdministrator(); err == nil || err.Error() != "effective setup identity is not an administrator" {
		return errHelperPeer
	}
	command := exec.Command(request.Path, "hello-v1", strconv.FormatUint(uint64(request.BrokerPID), 10), request.Suffix, strconv.FormatUint(request.BrokerCreated, 10))
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	suite := &helperFixtureSuite{}
	process := suite.start(t, command)
	defer process.cleanup(t)
	if _, err := helperProcessCreated(process.process); err != nil {
		return errHelperPeer
	}
	process.wait(t, false)
	var code uint32
	if windows.GetExitCodeProcess(process.process, &code) != nil || code != 1 || process.stdout.Len() != 0 || process.stderr.String() != "helper: denied\n" {
		return errHelperPeer
	}
	return nil
}

func helperFixtureChildServer(request helperFixtureRequest, encoder *json.Encoder) int {
	broker, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, request.BrokerPID)
	if err != nil {
		return 125
	}
	defer windows.CloseHandle(broker)
	created, err := helperProcessCreated(broker)
	identity, identityErr := helperProcessIdentity(broker)
	if errors.Join(err, identityErr) != nil || created != request.BrokerCreated || helperProcessLive(broker) != nil {
		return 125
	}
	if encoder.Encode(helperFixtureReply{OK: true}) != nil {
		return 125
	}
	pipe, err := createHelperPipe(request.Suffix, identity.logonSID, broker, time.Now().Add(10*time.Second))
	if err != nil {
		return 125
	}
	defer pipe.Close()
	if pipe.SetDeadline(time.Now().Add(10*time.Second)) != nil || readHelperFrame(pipe, helperHello) != nil {
		return 125
	}
	if request.Mode == "abnormal" {
		return 7
	}
	if writeHelperFrame(pipe, helperAuthenticated) != nil || readHelperFrame(pipe, helperExit) != nil {
		return 125
	}
	if encoder.Encode(helperFixtureReply{OK: true}) != nil {
		return 125
	}
	if request.Mode == "hung" {
		time.Sleep(45 * time.Second)
	}
	return 0
}
