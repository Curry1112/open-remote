package network

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var errHelperPeer = errors.New("helper peer denied")

type helperShellExecuteInfo struct {
	size       uint32
	mask       uint32
	window     windows.Handle
	verb       *uint16
	file       *uint16
	parameters *uint16
	directory  *uint16
	show       int32
	instance   windows.Handle
	idList     unsafe.Pointer
	class      *uint16
	classKey   windows.Handle
	hotKey     uint32
	icon       windows.Handle
	process    windows.Handle
}

var helperShellExecute = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW")

// HelperMain is the fixed command entry; neither role reads standard input.
func HelperMain(args []string, stdout, stderr io.Writer) int {
	parsed, err := parseHelperArgs(args)
	if err != nil {
		_, _ = io.WriteString(stderr, "helper: usage\n")
		return 1
	}
	if !parsed.probe {
		if err := serveHelper(parsed.brokerPID, parsed.suffix, parsed.brokerCreated); err != nil {
			category := "denied"
			if errors.Is(err, os.ErrDeadlineExceeded) {
				category = "timeout"
			}
			_, _ = io.WriteString(stderr, "helper: "+category+"\n")
			return 1
		}
		return 0
	}
	outcome := probeHelper()
	data, err := encodeHelperOutcome(outcome)
	if err != nil {
		return 1
	}
	data = append(data, '\n')
	if written, err := stdout.Write(data); err != nil || written != len(data) {
		return 1
	}
	switch outcome {
	case helperOutcomeAuthenticated:
		return 0
	case helperOutcomeCancelled:
		return 2
	case helperOutcomeTimeout:
		return 3
	case helperOutcomeUnavailable:
		return 4
	default:
		return 1
	}
}

// installedHelper borrows the already checked file; Payload retains ownership.
func installedHelper(payload *Payload) (*os.File, error) {
	file := payload.children["network-helper.exe"]
	if file == nil || payload.directory == nil || file.Name() != filepath.Join(payload.directory.Name(), "network-helper.exe") {
		return nil, errHelperPeer
	}
	return file, nil
}

func checkHelperImage(file *os.File) error {
	module, err := os.Executable()
	if err != nil {
		return err
	}
	module, err = localPath(module)
	if err != nil || !strings.EqualFold(module, file.Name()) {
		return errHelperPeer
	}
	current, err := os.Open(module)
	if err != nil {
		return err
	}
	actual, actualErr := current.Stat()
	expected, expectedErr := file.Stat()
	closeErr := current.Close()
	if err := errors.Join(actualErr, expectedErr, closeErr); err != nil {
		return err
	}
	if !os.SameFile(actual, expected) {
		return errHelperPeer
	}
	return nil
}

func probeHelper() (outcome helperOutcome) {
	outcome = helperOutcomeUnavailable
	payload, err := OpenInstalled()
	if err != nil {
		return outcome
	}
	defer func() {
		if payload.Close() != nil {
			outcome = helperOutcomeDenied
		}
	}()
	image, err := installedHelper(payload)
	if err != nil || checkHelperImage(image) != nil {
		return outcome
	}
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return helperOutcomeDenied
	}
	created, err := helperProcessCreated(windows.CurrentProcess())
	if err != nil {
		return helperOutcomeDenied
	}
	suffix := hex.EncodeToString(nonce[:])
	parameters := "hello-v1 " + strconv.Itoa(os.Getpid()) + " " + suffix + " " + strconv.FormatUint(created, 10)
	process, connectDeadline, err := launchHelper(image.Name(), parameters)
	if err != nil {
		if errors.Is(err, windows.ERROR_CANCELLED) {
			return helperOutcomeCancelled
		}
		return helperOutcomeDenied
	}
	if process == 0 {
		return helperOutcomeDenied
	}
	defer func() {
		if windows.CloseHandle(process) != nil {
			outcome = helperOutcomeDenied
		}
	}()
	if err := exchangeHelper(process, suffix, connectDeadline); err != nil {
		if errors.Is(err, os.ErrDeadlineExceeded) {
			return helperOutcomeTimeout
		}
		return helperOutcomeDenied
	}
	return helperOutcomeAuthenticated
}

func launchHelper(image, parameters string) (windows.Handle, time.Time, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE); err != nil && !errors.Is(err, syscall.Errno(1)) {
		return 0, time.Time{}, err
	}
	defer windows.CoUninitialize()
	verb, err := windows.UTF16PtrFromString("runas")
	if err != nil {
		return 0, time.Time{}, err
	}
	file, err := windows.UTF16PtrFromString(image)
	if err != nil {
		return 0, time.Time{}, err
	}
	args, err := windows.UTF16PtrFromString(parameters)
	if err != nil {
		return 0, time.Time{}, err
	}
	directory, err := windows.UTF16PtrFromString(filepath.Dir(image))
	if err != nil {
		return 0, time.Time{}, err
	}
	info := helperShellExecuteInfo{
		size: uint32(unsafe.Sizeof(helperShellExecuteInfo{})), mask: 0x140,
		verb: verb, file: file, parameters: args, directory: directory,
	}
	result, _, callErr := helperShellExecute.Call(uintptr(unsafe.Pointer(&info)))
	connectDeadline := time.Now().Add(10 * time.Second)
	if uint32(result) == 0 {
		if callErr == syscall.Errno(0) {
			return 0, time.Time{}, errHelperPeer
		}
		return 0, time.Time{}, callErr
	}
	return info.process, connectDeadline, nil
}

func helperProcessLive(process windows.Handle) error {
	status, err := windows.WaitForSingleObject(process, 0)
	if err != nil {
		return err
	}
	if status != uint32(windows.WAIT_TIMEOUT) {
		return errHelperPeer
	}
	return nil
}

func observeHelperExit(process windows.Handle, deadline time.Time) error {
	milliseconds, err := helperWaitMilliseconds(deadline)
	if err != nil {
		return err
	}
	status, err := windows.WaitForSingleObject(process, milliseconds)
	if err != nil {
		return err
	}
	if status == uint32(windows.WAIT_TIMEOUT) {
		return os.ErrDeadlineExceeded
	}
	if status != windows.WAIT_OBJECT_0 {
		return errHelperPeer
	}
	var code uint32
	if err := windows.GetExitCodeProcess(process, &code); err != nil {
		return err
	}
	if code != 0 {
		return errHelperPeer
	}
	return nil
}

// The caller joins this watcher before releasing the borrowed process handle.
func watchHelperProcess(process windows.Handle, pipe *os.File) func() error {
	stop := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		ticker := time.NewTicker(20 * time.Millisecond)
		defer ticker.Stop()
		for {
			status, waitErr := windows.WaitForSingleObject(process, 0)
			if waitErr != nil || status != uint32(windows.WAIT_TIMEOUT) {
				if waitErr == nil && status != windows.WAIT_OBJECT_0 {
					waitErr = errHelperPeer
				}
				closeErr := pipe.Close()
				if errors.Is(closeErr, os.ErrClosed) {
					closeErr = nil
				}
				done <- errors.Join(waitErr, closeErr)
				return
			}
			select {
			case <-stop:
				done <- nil
				return
			case <-ticker.C:
			}
		}
	}()
	return func() error {
		close(stop)
		return <-done
	}
}

// exchangeHelper borrows process; its owner closes it after this function returns.
func exchangeHelper(process windows.Handle, suffix string, connectDeadline time.Time) (err error) {
	var pipe *os.File
	var stop func() error
	var exitDeadline time.Time
	closePipe := func() {
		if pipe != nil {
			if closeErr := pipe.Close(); !errors.Is(closeErr, os.ErrClosed) {
				err = errors.Join(err, closeErr)
			}
		}
	}
	stopWatcher := func() {
		if stop != nil {
			err = errors.Join(err, stop())
			stop = nil
		}
	}
	defer func() {
		if err != nil {
			exitDeadline = time.Now().Add(5 * time.Second)
			closePipe()
			stopWatcher()
		}
		err = errors.Join(err, observeHelperExit(process, exitDeadline))
		closePipe()
		stopWatcher()
	}()
	if err := helperProcessLive(process); err != nil {
		return err
	}
	expectedPID, err := windows.GetProcessId(process)
	if err != nil {
		return err
	}
	broker, err := helperProcessIdentity(windows.CurrentProcess())
	if err != nil {
		return err
	}
	helper, err := helperProcessIdentity(process)
	if err != nil {
		return err
	}
	elevated, err := helperProcessElevated(process)
	if err != nil {
		return err
	}
	if !elevated || broker.userSID != helper.userSID || broker.sessionID != helper.sessionID {
		return errHelperPeer
	}
	pipe, err = openHelperPipe(suffix, process, connectDeadline)
	if err != nil {
		return err
	}
	actualPID, err := helperPipePeerPID(pipe, false)
	if err != nil {
		return err
	}
	if actualPID != expectedPID {
		return errHelperPeer
	}
	if err := helperProcessLive(process); err != nil {
		return err
	}
	if err := pipe.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return err
	}
	stop = watchHelperProcess(process, pipe)
	if err := writeHelperFrame(pipe, helperHello); err != nil {
		return err
	}
	if err := readHelperFrame(pipe, helperAuthenticated); err != nil {
		return err
	}
	if err := writeHelperFrame(pipe, helperExit); err != nil {
		return err
	}
	exitDeadline = time.Now().Add(5 * time.Second)
	return nil
}

func serveHelper(brokerPID uint32, suffix string, brokerCreated uint64) (err error) {
	if err := effectiveAdministrator(); err != nil {
		return err
	}
	payload, err := OpenInstalled()
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, payload.Close()) }()
	image, err := installedHelper(payload)
	if err != nil {
		return err
	}
	if err := checkHelperImage(image); err != nil {
		return err
	}
	brokerProcess, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, brokerPID)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, windows.CloseHandle(brokerProcess)) }()
	if err := helperProcessLive(brokerProcess); err != nil {
		return err
	}
	created, err := helperProcessCreated(brokerProcess)
	if err != nil {
		return err
	}
	if created != brokerCreated {
		return errHelperPeer
	}
	broker, err := helperProcessIdentity(brokerProcess)
	if err != nil {
		return err
	}
	helper, err := helperProcessIdentity(windows.CurrentProcess())
	if err != nil {
		return err
	}
	if err := matchHelperBroker(helper, broker, helperLinkedIdentity); err != nil {
		return err
	}
	pipe, err := createHelperPipe(suffix, broker.logonSID, brokerProcess, time.Now().Add(10*time.Second))
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := pipe.Close(); !errors.Is(closeErr, os.ErrClosed) {
			err = errors.Join(err, closeErr)
		}
	}()
	actualPID, err := helperPipePeerPID(pipe, true)
	if err != nil {
		return err
	}
	if actualPID != brokerPID {
		return errHelperPeer
	}
	if err := helperProcessLive(brokerProcess); err != nil {
		return err
	}
	if err := pipe.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return err
	}
	stop := watchHelperProcess(brokerProcess, pipe)
	defer func() { err = errors.Join(err, stop()) }()
	if err := readHelperFrame(pipe, helperHello); err != nil {
		return err
	}
	if err := writeHelperFrame(pipe, helperAuthenticated); err != nil {
		return err
	}
	return readHelperFrame(pipe, helperExit)
}
