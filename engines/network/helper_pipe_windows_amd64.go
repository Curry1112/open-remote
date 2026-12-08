package network

import (
	"errors"
	"os"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const helperPipeAccess uint32 = 0x12019b

func helperPipeSDDL(brokerLogonSID string) string {
	return "O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;RC;;;OW)(A;;0x12019b;;;" + brokerLogonSID + ")S:(ML;;NW;;;ME)"
}

func helperWaitMilliseconds(deadline time.Time) (uint32, error) {
	remaining := time.Until(deadline)
	if remaining <= 0 {
		return 0, os.ErrDeadlineExceeded
	}
	return uint32((remaining-1)/time.Millisecond + 1), nil
}

func createHelperPipe(suffix, brokerLogonSID string, broker windows.Handle, deadline time.Time) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(`\\.\pipe\OpenRemote.Helper.v1.` + suffix)
	if err != nil {
		return nil, err
	}
	sd, err := windows.SecurityDescriptorFromString(helperPipeSDDL(brokerLogonSID))
	if err != nil {
		return nil, err
	}
	attributes := windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: sd,
	}
	pipe, err := windows.CreateNamedPipe(name,
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_FIRST_PIPE_INSTANCE|windows.FILE_FLAG_OVERLAPPED,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		1, 260, 260, 0, &attributes)
	runtime.KeepAlive(sd)
	if err != nil {
		return nil, err
	}
	if err := helperPipeConnect(pipe, broker, deadline); err != nil {
		return nil, errors.Join(err, windows.CloseHandle(pipe))
	}
	if err := helperPipeProcessRunning(broker); err != nil {
		return nil, errors.Join(err, windows.CloseHandle(pipe))
	}
	return helperPipeFile(pipe, deadline)
}

func helperPipeConnect(pipe, broker windows.Handle, deadline time.Time) error {
	event, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(event)
	overlapped := windows.Overlapped{HEvent: event}
	var pinner runtime.Pinner
	pinner.Pin(&overlapped)
	defer pinner.Unpin()
	switch err := windows.ConnectNamedPipe(pipe, &overlapped); err {
	case nil, windows.ERROR_PIPE_CONNECTED:
		return nil
	case windows.ERROR_IO_PENDING:
	default:
		return err
	}

	milliseconds, waitErr := helperWaitMilliseconds(deadline)
	if waitErr == nil {
		var state uint32
		state, waitErr = windows.WaitForMultipleObjects([]windows.Handle{event, broker}, false, milliseconds)
		if waitErr == nil {
			switch state {
			case windows.WAIT_OBJECT_0:
				var transferred uint32
				resultErr := windows.GetOverlappedResult(pipe, &overlapped, &transferred, false)
				if resultErr != windows.ERROR_IO_INCOMPLETE {
					return resultErr
				}
				waitErr = resultErr
			case windows.WAIT_OBJECT_0 + 1:
				waitErr = errors.New("helper pipe peer exited")
			case uint32(windows.WAIT_TIMEOUT):
				waitErr = os.ErrDeadlineExceeded
			default:
				waitErr = errors.New("unexpected helper pipe wait result")
			}
		}
	}
	// Cancellation requests completion; the OVERLAPPED stays pinned until drained.
	cancelErr := windows.CancelIoEx(pipe, &overlapped)
	if cancelErr == windows.ERROR_NOT_FOUND {
		cancelErr = nil
	}
	var transferred uint32
	resultErr := windows.GetOverlappedResult(pipe, &overlapped, &transferred, true)
	if resultErr == windows.ERROR_OPERATION_ABORTED {
		resultErr = nil
	}
	return errors.Join(waitErr, cancelErr, resultErr)
}

func openHelperPipe(suffix string, helper windows.Handle, deadline time.Time) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(`\\.\pipe\OpenRemote.Helper.v1.` + suffix)
	if err != nil {
		return nil, err
	}
	var lastOpenErr error
	for {
		if err := helperPipeProcessRunning(helper); err != nil {
			return nil, err
		}
		milliseconds, err := helperWaitMilliseconds(deadline)
		if err != nil {
			return nil, errors.Join(err, lastOpenErr)
		}
		pipe, err := windows.CreateFile(name, helperPipeAccess, 0, nil, windows.OPEN_EXISTING,
			windows.FILE_FLAG_OVERLAPPED|windows.SECURITY_SQOS_PRESENT|windows.SECURITY_IDENTIFICATION, 0)
		if err == nil {
			if err := helperPipeProcessRunning(helper); err != nil {
				return nil, errors.Join(err, windows.CloseHandle(pipe))
			}
			return helperPipeFile(pipe, deadline)
		}
		if !helperPipeOpenRetryable(err) {
			return nil, err
		}
		lastOpenErr = err
		if milliseconds > 10 {
			milliseconds = 10
		}
		state, err := windows.WaitForSingleObject(helper, milliseconds)
		if err != nil {
			return nil, err
		}
		switch state {
		case uint32(windows.WAIT_TIMEOUT):
		case windows.WAIT_OBJECT_0:
			return nil, errors.New("helper pipe peer exited")
		default:
			return nil, errors.New("unexpected helper pipe wait result")
		}
	}
}

func helperPipeOpenRetryable(err error) bool {
	return err == windows.ERROR_FILE_NOT_FOUND || err == windows.ERROR_PIPE_BUSY
}

func helperPipeFile(handle windows.Handle, deadline time.Time) (*os.File, error) {
	if _, err := helperWaitMilliseconds(deadline); err != nil {
		return nil, errors.Join(err, windows.CloseHandle(handle))
	}
	file := os.NewFile(uintptr(handle), "helper-pipe")
	if err := file.SetDeadline(deadline); err != nil {
		return nil, errors.Join(err, file.Close())
	}
	return file, nil
}

func helperPipeProcessRunning(process windows.Handle) error {
	state, err := windows.WaitForSingleObject(process, 0)
	if err != nil {
		return err
	}
	switch state {
	case uint32(windows.WAIT_TIMEOUT):
		return nil
	case windows.WAIT_OBJECT_0:
		return errors.New("helper pipe peer exited")
	default:
		return errors.New("unexpected helper pipe wait result")
	}
}

func helperPipePeerPID(pipe *os.File, queryClient bool) (uint32, error) {
	raw, err := pipe.SyscallConn()
	if err != nil {
		return 0, err
	}
	var pid uint32
	var queryErr error
	err = raw.Control(func(handle uintptr) {
		if queryClient {
			queryErr = windows.GetNamedPipeClientProcessId(windows.Handle(handle), &pid)
		} else {
			queryErr = windows.GetNamedPipeServerProcessId(windows.Handle(handle), &pid)
		}
	})
	if err != nil || queryErr != nil {
		return 0, errors.Join(err, queryErr)
	}
	if pid == 0 {
		return 0, errors.New("invalid helper pipe peer PID")
	}
	return pid, nil
}
