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
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type joinCoreProcess struct {
	process windows.Handle
	job     windows.Handle
	state   *os.File
	resumed bool
}

var errJoinCleanup = errors.New("join cleanup unconfirmed")

func startJoinCore(payload *Payload, material joinControlFrame, cancelled <-chan struct{}) (_ *joinCoreProcess, err error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	id[6] = id[6]&0x0f | 0x40
	id[8] = id[8]&0x3f | 0x80
	hexID := hex.EncodeToString(id[:])
	instanceID := hexID[:8] + "-" + hexID[8:12] + "-" + hexID[12:16] + "-" + hexID[16:20] + "-" + hexID[20:]
	configuration, err := joinCoreConfig(material, instanceID)
	if err != nil {
		return nil, err
	}
	defer func() {
		for index := range configuration {
			configuration[index] = 0
		}
	}()
	core := &joinCoreProcess{}
	defer func() {
		if err != nil {
			// A process resumed before a failed startup may have created an adapter whose projection was not received.
			confirmed := stopJoinCore(core, nil)
			if !confirmed || core.resumed {
				err = errors.Join(err, errJoinCleanup)
			}
		}
	}()
	core.job, err = windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = windows.SetInformationJobObject(core.job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return nil, err
	}
	stateReader, stateWriter, err := createJoinCoreStatePipe()
	if err != nil {
		return nil, err
	}
	core.state = stateReader
	defer stateWriter.Close()
	stdinReader, stdinWriter, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer stdinReader.Close()
	defer stdinWriter.Close()
	if err := windows.SetHandleInformation(windows.Handle(stdinReader.Fd()), windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
		return nil, err
	}
	nulName, _ := windows.UTF16PtrFromString("NUL")
	attributes := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), InheritHandle: 1}
	nul, err := windows.CreateFile(nulName, windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, &attributes, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(nul)
	attributeList, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return nil, err
	}
	defer attributeList.Delete()
	handles := []windows.Handle{windows.Handle(stdinReader.Fd()), windows.Handle(stateWriter.Fd()), nul}
	if err := attributeList.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])); err != nil {
		return nil, err
	}
	startup := windows.StartupInfoEx{StartupInfo: windows.StartupInfo{Cb: uint32(unsafe.Sizeof(windows.StartupInfoEx{})), Flags: windows.STARTF_USESTDHANDLES, StdInput: handles[0], StdOutput: nul, StdErr: nul}, ProcThreadAttributeList: attributeList.List()}
	image, err := windows.UTF16PtrFromString(payload.CorePath)
	if err != nil {
		return nil, err
	}
	directory, err := windows.UTF16PtrFromString(filepath.Dir(payload.CorePath))
	if err != nil {
		return nil, err
	}
	commandLine, err := windows.UTF16PtrFromString(windows.ComposeCommandLine([]string{payload.CorePath, "--config-file", "-", "--disable-rpc", "--disable-env-parsing", "--secure-mode", "--owned-state-handle", strconv.FormatUint(uint64(handles[1]), 10), "--console-log-level", "off", "--file-log-level", "off"}))
	if err != nil {
		return nil, err
	}
	windowsDirectory, err := windows.GetSystemWindowsDirectory()
	if err != nil {
		return nil, err
	}
	entries := joinCoreEnvironment([]string{"SystemRoot=" + windowsDirectory, "WINDIR=" + windowsDirectory})
	environment := []uint16{}
	for _, entry := range entries {
		encoded, err := windows.UTF16FromString(entry)
		if err != nil {
			return nil, err
		}
		environment = append(environment, encoded...)
	}
	environment = append(environment, 0)
	select {
	case <-cancelled:
		return nil, io.EOF
	default:
	}
	var process windows.ProcessInformation
	if err := windows.CreateProcess(image, commandLine, nil, nil, true, windows.CREATE_SUSPENDED|windows.CREATE_NO_WINDOW|windows.CREATE_UNICODE_ENVIRONMENT|windows.EXTENDED_STARTUPINFO_PRESENT, &environment[0], directory, &startup.StartupInfo, &process); err != nil {
		return nil, err
	}
	core.process = process.Process
	defer windows.CloseHandle(process.Thread)
	runtime.KeepAlive(handles)
	runtime.KeepAlive(attributeList)
	runtime.KeepAlive(environment)
	if err := windows.AssignProcessToJobObject(core.job, core.process); err != nil {
		_ = windows.TerminateProcess(core.process, 1)
		return nil, err
	}
	select {
	case <-cancelled:
		return nil, io.EOF
	default:
	}
	if _, err := windows.ResumeThread(process.Thread); err != nil {
		return nil, err
	}
	core.resumed = true
	// Parent copies of child-only handles must not keep either exclusive stream alive.
	if err := stateWriter.Close(); err != nil {
		return nil, err
	}
	if err := stdinReader.Close(); err != nil {
		return nil, err
	}
	written := make(chan error, 1)
	go func() {
		count, writeErr := stdinWriter.Write(configuration)
		if writeErr == nil && count != len(configuration) {
			writeErr = io.ErrShortWrite
		}
		written <- errors.Join(writeErr, stdinWriter.Close())
	}()
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	select {
	case err := <-written:
		if err != nil {
			return nil, err
		}
	case <-timer.C:
		_ = stdinWriter.Close()
		<-written
		return nil, errJoinTimeout
	case <-cancelled:
		_ = stdinWriter.Close()
		<-written
		return nil, io.EOF
	}
	return core, nil
}

func createJoinCoreStatePipe() (_ *os.File, _ *os.File, err error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, nil, err
	}
	name, err := windows.UTF16PtrFromString(`\\.\pipe\OpenRemote.CoreState.v1.` + hex.EncodeToString(nonce[:]))
	if err != nil {
		return nil, nil, err
	}
	sd, err := windows.SecurityDescriptorFromString("O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)")
	if err != nil {
		return nil, nil, err
	}
	serverAttributes := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	server, err := windows.CreateNamedPipe(name, windows.PIPE_ACCESS_INBOUND|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_FIRST_PIPE_INSTANCE, windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS, 1, 516, 516, 0, &serverAttributes)
	runtime.KeepAlive(sd)
	if err != nil {
		return nil, nil, err
	}
	var client windows.Handle
	defer func() {
		if err != nil {
			_ = windows.CloseHandle(server)
			if client != 0 {
				_ = windows.CloseHandle(client)
			}
		}
	}()
	clientAttributes := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), InheritHandle: 1}
	client, err = windows.CreateFile(name, windows.GENERIC_WRITE, 0, &clientAttributes, windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		return nil, nil, err
	}
	if err := helperPipeConnect(server, windows.CurrentProcess(), time.Now().Add(10*time.Second)); err != nil {
		return nil, nil, err
	}
	return os.NewFile(uintptr(server), "core-state-reader"), os.NewFile(uintptr(client), "core-state-writer"), nil
}

func stopJoinCore(core *joinCoreProcess, owned map[uint64]struct{}) bool {
	confirmed := !core.resumed || len(owned) != 0
	if core.job != 0 {
		if err := windows.TerminateJobObject(core.job, 1); err != nil {
			confirmed = false
		}
		if err := windows.CloseHandle(core.job); err != nil {
			confirmed = false
		}
		core.job = 0
	}
	if core.process != 0 {
		state, err := windows.WaitForSingleObject(core.process, 5000)
		if err != nil || state != windows.WAIT_OBJECT_0 {
			confirmed = false
		}
		if err := windows.CloseHandle(core.process); err != nil {
			confirmed = false
		}
		core.process = 0
	}
	if core.state != nil {
		if err := core.state.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			confirmed = false
		}
		core.state = nil
	}
	deadline := time.Now().Add(15 * time.Second)
	for {
		absent := true
		for luid := range owned {
			clear, err := joinResourcesAbsent(luid)
			if err != nil || !clear {
				absent = false
				break
			}
		}
		if absent {
			return confirmed
		}
		if !time.Now().Before(deadline) {
			return false
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// Native lookup below never modifies an interface, IP address or route.
func sampleJoinAddress(luid uint64) (string, error) {
	row := windows.MibIfRow2{InterfaceLuid: luid}
	if err := windows.GetIfEntry2Ex(windows.MibIfEntryNormalWithoutStatistics, &row); err != nil {
		return "", err
	}
	if row.OperStatus != windows.IfOperStatusUp {
		return "", nil
	}
	var addresses *windows.MibUnicastIpAddressTable
	if err := windows.GetUnicastIpAddressTable(windows.AF_INET, &addresses); err != nil {
		return "", err
	}
	if addresses == nil {
		return "", errJoinProtocol
	}
	defer windows.FreeMibTable(unsafe.Pointer(addresses))
	var routes *windows.MibIpForwardTable2
	if err := windows.GetIpForwardTable2(windows.AF_INET, &routes); err != nil {
		return "", err
	}
	if routes == nil {
		return "", errJoinProtocol
	}
	defer windows.FreeMibTable(unsafe.Pointer(routes))
	return joinAddressFromRows(luid, unsafe.Slice(&addresses.Table[0], addresses.NumEntries), routes.Rows())
}

func joinResourcesAbsent(luid uint64) (bool, error) {
	row := windows.MibIfRow2{InterfaceLuid: luid}
	err := windows.GetIfEntry2Ex(windows.MibIfEntryNormalWithoutStatistics, &row)
	if err == nil {
		return false, nil
	}
	if !errors.Is(err, windows.ERROR_NOT_FOUND) && !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return false, err
	}
	var addresses *windows.MibUnicastIpAddressTable
	if err := windows.GetUnicastIpAddressTable(windows.AF_INET, &addresses); err != nil {
		return false, err
	}
	if addresses == nil {
		return false, errJoinProtocol
	}
	defer windows.FreeMibTable(unsafe.Pointer(addresses))
	for _, address := range unsafe.Slice(&addresses.Table[0], addresses.NumEntries) {
		if address.InterfaceLuid == luid {
			return false, nil
		}
	}
	var routes *windows.MibIpForwardTable2
	if err := windows.GetIpForwardTable2(windows.AF_INET, &routes); err != nil {
		return false, err
	}
	if routes == nil {
		return false, errJoinProtocol
	}
	defer windows.FreeMibTable(unsafe.Pointer(routes))
	for _, route := range routes.Rows() {
		if route.InterfaceLuid == luid {
			return false, nil
		}
	}
	return true, nil
}

func joinAddressFromRows(luid uint64, addresses []windows.MibUnicastIpAddressRow, routes []windows.MibIpForwardRow2) (string, error) {
	result := ""
	for _, row := range addresses {
		if row.InterfaceLuid != luid || row.Address.Family != windows.AF_INET || row.DadState != windows.IpDadStatePreferred || row.ValidLifetime == 0 || row.OnLinkPrefixLength == 0 || row.OnLinkPrefixLength > 32 {
			continue
		}
		address := (*windows.RawSockaddrInet4)(unsafe.Pointer(&row.Address)).Addr
		text := strconv.Itoa(int(address[0])) + "." + strconv.Itoa(int(address[1])) + "." + strconv.Itoa(int(address[2])) + "." + strconv.Itoa(int(address[3]))
		if !usableJoinIPv4(text) {
			continue
		}
		hasRoute := false
		for _, route := range routes {
			if route.InterfaceLuid != luid || route.DestinationPrefix.Prefix.Family != windows.AF_INET || route.DestinationPrefix.PrefixLength != row.OnLinkPrefixLength || route.NextHop.Family != windows.AF_INET || route.ValidLifetime == 0 {
				continue
			}
			nextHop := (*windows.RawSockaddrInet4)(unsafe.Pointer(&route.NextHop)).Addr
			prefix := (*windows.RawSockaddrInet4)(unsafe.Pointer(&route.DestinationPrefix.Prefix)).Addr
			mask := ^uint32(0) << (32 - row.OnLinkPrefixLength)
			value := uint32(address[0])<<24 | uint32(address[1])<<16 | uint32(address[2])<<8 | uint32(address[3])
			network := uint32(prefix[0])<<24 | uint32(prefix[1])<<16 | uint32(prefix[2])<<8 | uint32(prefix[3])
			if nextHop == [4]byte{} && value&mask == network {
				hasRoute = true
				break
			}
		}
		if !hasRoute {
			continue
		}
		if result != "" && result != text {
			return "", errJoinProtocol
		}
		result = text
	}
	return result, nil
}
