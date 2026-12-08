package network

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"time"

	"golang.org/x/sys/windows"
)

// JoinHelperMain preserves the non-reading probe entry while join-v1 alone owns stdin.
func JoinHelperMain(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	parsed, err := parseJoinHelperArgs(args)
	if err != nil {
		return HelperMain(args, stdout, stderr)
	}
	if parsed.role == "locate-v1" {
		payload, err := OpenInstalled()
		if err != nil {
			_, _ = io.WriteString(stderr, "helper: deployment-unavailable\n")
			return 4
		}
		image, imageErr := installedHelper(payload)
		var data []byte
		if imageErr == nil {
			data, imageErr = json.Marshal(struct {
				Version int    `json:"version"`
				Path    string `json:"path"`
			}{1, image.Name()})
		}
		closeErr := payload.Close()
		if imageErr != nil || closeErr != nil || len(data) > 2047 {
			_, _ = io.WriteString(stderr, "helper: deployment-unavailable\n")
			return 4
		}
		data = append(data, '\n')
		if written, err := stdout.Write(data); err != nil || written != len(data) {
			return 1
		}
		return 0
	}
	if parsed.role == "join-v1" {
		return joinBroker(stdin, stdout, stderr)
	}
	failure, cleanup := serveJoinHelper(parsed)
	if failure != "" || !cleanup {
		if !cleanup {
			if failure == "" {
				_, _ = io.WriteString(stderr, "helper: cleanup-unconfirmed\n")
			} else {
				_, _ = fmt.Fprintf(stderr, "helper: %s; cleanup-unconfirmed\n", failure)
			}
		} else {
			_, _ = io.WriteString(stderr, "helper: "+failure+"\n")
		}
		return 1
	}
	return 0
}

type joinHelperLaunch struct {
	process  windows.Handle
	deadline time.Time
	err      error
}

func joinFailure(err error) string {
	switch {
	case errors.Is(err, windows.ERROR_CANCELLED):
		return "cancelled"
	case errors.Is(err, os.ErrDeadlineExceeded), errors.Is(err, errJoinTimeout):
		return "timeout"
	case errors.Is(err, errJoinProtocol):
		return "protocol"
	default:
		return "denied"
	}
}

func joinBroker(stdin io.Reader, stdout, stderr io.Writer) (result int) {
	pump := newJoinStatusPump(stdout)
	failure := ""
	defer func() {
		if pump.finish(failure) != nil || failure != "" {
			result = 1
		}
	}()
	cancelled := make(chan struct{})
	defer close(cancelled)
	input := superviseJoinInput(stdin, cancelled)
	var material joinControlFrame
	select {
	case first := <-input.material:
		if first.err != nil {
			failure = joinFailure(first.err)
			return 1
		}
		material = first.frame
	case <-pump.done:
		failure = "protocol"
		return 1
	}
	stop := watchJoinStop(input.stopped, cancelled)
	completed := make(chan string, 1)
	authenticated := make(chan struct{})
	go func(material joinControlFrame) {
		completed <- joinBrokerSession(material, stop, pump, cancelled, authenticated)
	}(material)
	material = joinControlFrame{}
	failure = waitJoinBrokerSession(completed, authenticated, stop, pump.done, 25*time.Second)
	return 0
}

func joinBrokerSession(material joinControlFrame, input *joinStopSignal, pump *joinStatusPump, cancelled <-chan struct{}, authenticated chan<- struct{}) (failure string) {
	payload, err := OpenInstalled()
	if err != nil {
		return "deployment-unavailable"
	}
	defer payload.Close()
	image, err := installedHelper(payload)
	if err != nil || checkHelperImage(image) != nil {
		return "denied"
	}
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "denied"
	}
	created, err := helperProcessCreated(windows.CurrentProcess())
	if err != nil {
		return "denied"
	}
	suffix := hex.EncodeToString(nonce[:])
	parameters := "serve-join-v1 " + strconv.Itoa(os.Getpid()) + " " + suffix + " " + strconv.FormatUint(created, 10)
	select {
	case <-input.done:
		return input.failure()
	default:
	}
	launched := make(chan joinHelperLaunch)
	go func() {
		process, deadline, err := launchHelper(image.Name(), parameters)
		select {
		case launched <- joinHelperLaunch{process, deadline, err}:
		case <-cancelled:
			if process != 0 {
				_ = windows.CloseHandle(process)
			}
		}
	}()
	var helper windows.Handle
	var deadline time.Time
	select {
	case <-input.done:
		return input.failure()
	case <-pump.done:
		return "protocol"
	case launch := <-launched:
		if launch.err != nil || launch.process == 0 {
			return joinFailure(launch.err)
		}
		helper, deadline = launch.process, launch.deadline
	}
	defer windows.CloseHandle(helper)
	pipe, err := openJoinHelperPipe(helper, suffix, deadline)
	if err != nil {
		return joinFailure(err)
	}
	defer pipe.Close()
	stop := watchHelperProcess(helper, pipe)
	defer stop()
	// Publish authentication before any material can reach the helper; a cancelled pre-auth worker cannot start a core.
	close(authenticated)
	select {
	case <-input.done:
		return input.failure()
	default:
	}
	if err := pipe.SetWriteDeadline(joinFrameDeadline(time.Now())); err != nil {
		return "cleanup-unconfirmed"
	}
	if err := writeJoinControlFrame(pipe, material); err != nil {
		return "cleanup-unconfirmed"
	}
	material = joinControlFrame{}
	states := make(chan joinBrokerFrame, 1)
	stateErrors := make(chan error, 1)
	go func() {
		var sequence uint64
		for {
			if err := pipe.SetReadDeadline(joinFrameDeadline(time.Now())); err != nil {
				stateErrors <- err
				return
			}
			state, err := readJoinBrokerFrame(pipe, sequence)
			if err != nil {
				stateErrors <- err
				return
			}
			sequence = state.Sequence
			select {
			case states <- state:
			case <-cancelled:
				return
			}
			if state.Status == "stopped" || state.Status == "failed" {
				return
			}
		}
	}()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	var heartbeat uint64
	stopping := false
	inputDone := input.done
	for {
		select {
		case <-inputDone:
			inputDone = nil
			stopping = true
			failure = input.failure()
			pump.update("waiting", nil, "")
			if err := pipe.SetWriteDeadline(joinFrameDeadline(time.Now())); err != nil {
				return "cleanup-unconfirmed"
			}
			if err := writeJoinControlFrame(pipe, joinControlFrame{action: joinControlLeave}); err != nil {
				return "cleanup-unconfirmed"
			}
		case state := <-states:
			if state.Status == "stopped" || state.Status == "failed" {
				if state.Error != nil && (failure == "" || *state.Error == "cleanup-unconfirmed") {
					failure = *state.Error
				}
				if err := observeHelperExit(helper, time.Now().Add(5*time.Second)); err != nil && failure == "" {
					failure = "cleanup-unconfirmed"
				}
				return failure
			}
			if !stopping {
				pump.update(state.Status, state.Address, "")
			}
		case <-ticker.C:
			if stopping {
				continue
			}
			heartbeat++
			if err := pipe.SetWriteDeadline(joinFrameDeadline(time.Now())); err != nil {
				return "cleanup-unconfirmed"
			}
			if err := writeJoinControlFrame(pipe, joinControlFrame{action: joinControlHeartbeat, sequence: heartbeat}); err != nil {
				return "cleanup-unconfirmed"
			}
		case <-stateErrors:
			return "cleanup-unconfirmed"
		case <-pump.done:
			return "cleanup-unconfirmed"
		}
	}
}

func openJoinHelperPipe(process windows.Handle, suffix string, deadline time.Time) (_ *os.File, err error) {
	if err := helperProcessLive(process); err != nil {
		return nil, err
	}
	expectedPID, err := windows.GetProcessId(process)
	if err != nil {
		return nil, err
	}
	broker, err := helperProcessIdentity(windows.CurrentProcess())
	if err != nil {
		return nil, err
	}
	helper, err := helperProcessIdentity(process)
	if err != nil {
		return nil, err
	}
	elevated, err := helperProcessElevated(process)
	if err != nil || !elevated || broker.userSID != helper.userSID || broker.sessionID != helper.sessionID {
		return nil, errHelperPeer
	}
	pipe, err := openHelperPipe(suffix, process, deadline)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			_ = pipe.Close()
		}
	}()
	pid, err := helperPipePeerPID(pipe, false)
	if err != nil || pid != expectedPID {
		return nil, errHelperPeer
	}
	if err := helperProcessLive(process); err != nil {
		return nil, err
	}
	if err := pipe.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return nil, err
	}
	if err := writeHelperFrame(pipe, helperHello); err != nil {
		return nil, err
	}
	if err := readHelperFrame(pipe, helperAuthenticated); err != nil {
		return nil, err
	}
	return pipe, nil
}

func acceptJoinBroker(args joinHelperArguments) (_ *Payload, _ windows.Handle, _ *os.File, err error) {
	if err := effectiveAdministrator(); err != nil {
		return nil, 0, nil, err
	}
	payload, err := OpenInstalled()
	if err != nil {
		return nil, 0, nil, err
	}
	var process windows.Handle
	var pipe *os.File
	defer func() {
		if err != nil {
			if pipe != nil {
				_ = pipe.Close()
			}
			if process != 0 {
				_ = windows.CloseHandle(process)
			}
			_ = payload.Close()
		}
	}()
	image, err := installedHelper(payload)
	if err != nil || checkHelperImage(image) != nil {
		return nil, 0, nil, errHelperPeer
	}
	process, err = windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, args.brokerPID)
	if err != nil {
		return nil, 0, nil, err
	}
	if err := helperProcessLive(process); err != nil {
		return nil, 0, nil, err
	}
	created, err := helperProcessCreated(process)
	if err != nil || created != args.brokerCreated {
		return nil, 0, nil, errHelperPeer
	}
	broker, err := helperProcessIdentity(process)
	if err != nil {
		return nil, 0, nil, err
	}
	helper, err := helperProcessIdentity(windows.CurrentProcess())
	if err != nil {
		return nil, 0, nil, err
	}
	if err := matchHelperBroker(helper, broker, helperLinkedIdentity); err != nil {
		return nil, 0, nil, err
	}
	pipe, err = createHelperPipe(args.suffix, broker.logonSID, process, time.Now().Add(10*time.Second))
	if err != nil {
		return nil, 0, nil, err
	}
	pid, err := helperPipePeerPID(pipe, true)
	if err != nil || pid != args.brokerPID {
		return nil, 0, nil, errHelperPeer
	}
	if err := helperProcessLive(process); err != nil {
		return nil, 0, nil, err
	}
	if err := pipe.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return nil, 0, nil, err
	}
	if err := readHelperFrame(pipe, helperHello); err != nil {
		return nil, 0, nil, err
	}
	if err := writeHelperFrame(pipe, helperAuthenticated); err != nil {
		return nil, 0, nil, err
	}
	return payload, process, pipe, nil
}

func serveJoinHelper(args joinHelperArguments) (failure string, cleanup bool) {
	payload, broker, pipe, err := acceptJoinBroker(args)
	if err != nil {
		return joinFailure(err), !errors.Is(err, errJoinCleanup)
	}
	defer payload.Close()
	defer windows.CloseHandle(broker)
	defer pipe.Close()
	stop := watchHelperProcess(broker, pipe)
	defer stop()
	// Read budgets are absolute per frame; the status writer has an independent budget.
	if err := pipe.SetReadDeadline(time.Time{}); err != nil {
		return joinFailure(err), true
	}
	pump := newJoinStatusPump(joinDeadlineWriter{pipe})
	defer func() {
		terminal := failure
		if !cleanup {
			terminal = "cleanup-unconfirmed"
		}
		_ = pump.finish(terminal)
	}()
	cancelled := make(chan struct{})
	defer close(cancelled)
	input := superviseJoinInput(pipe, cancelled)
	first := <-input.material
	if first.err != nil {
		return joinFailure(first.err), true
	}
	control := watchJoinStop(input.stopped, cancelled)
	core, err := startJoinCore(payload, first.frame, control.done)
	first = joinInputResult{}
	if err != nil {
		return joinFailure(err), !errors.Is(err, errJoinCleanup)
	}
	seen := map[uint64]struct{}{}
	defer func() {
		pump.update("waiting", nil, "")
		cleanup = stopJoinCore(core, seen)
	}()
	states := make(chan joinStateFrame, 1)
	stateErrors := make(chan error, 1)
	go readCoreJoinStates(core.state, states, stateErrors, cancelled)
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	var latest *joinStateFrame
	published := false
	for {
		select {
		case <-control.done:
			return control.failure(), false
		case <-pump.done:
			return "protocol", false
		case <-stateErrors:
			return "protocol", false
		case frame := <-states:
			if !joinProjectionFresh(frame, uint64(windows.DurationSinceBoot()/time.Millisecond)) || latest != nil && latest.nicGeneration == frame.nicGeneration && latest.luid != frame.luid {
				return "protocol", false
			}
			seen[frame.luid] = struct{}{}
			latest = &frame
			if frame.status == joinStateRevoked {
				pump.update("waiting", nil, "")
			}
		case <-ticker.C:
			if helperProcessLive(core.process) != nil {
				return "core-exited", false
			}
			var address string
			var sampleErr error
			if latest != nil && latest.status == joinStateReady {
				address, sampleErr = sampleJoinAddress(latest.luid)
			}
			ready, failure := joinProjectionOutcome(latest, uint64(windows.DurationSinceBoot()/time.Millisecond), address, sampleErr, published)
			if failure != "" {
				return failure, false
			}
			if !ready {
				pump.update("waiting", nil, "")
				continue
			}
			published = true
			pump.update("ready", &address, "")
		}
	}
}

type joinDeadlineWriter struct{ file *os.File }

func (writer joinDeadlineWriter) Write(data []byte) (int, error) {
	if err := writer.file.SetWriteDeadline(joinFrameDeadline(time.Now())); err != nil {
		return 0, err
	}
	return writer.file.Write(data)
}

func readCoreJoinStates(reader *os.File, states chan<- joinStateFrame, failures chan<- error, cancelled <-chan struct{}) {
	var previous *joinStateFrame
	for {
		// No frame before the first DHCP assignment is valid. Once a frame starts, fragments get one fixed budget.
		if err := reader.SetReadDeadline(time.Time{}); err != nil {
			failures <- err
			return
		}
		var prefix [1]byte
		if _, err := io.ReadFull(reader, prefix[:]); err != nil {
			failures <- err
			return
		}
		if err := reader.SetReadDeadline(joinFrameDeadline(time.Now())); err != nil {
			failures <- err
			return
		}
		frame, err := readJoinStateFrame(io.MultiReader(bytes.NewReader(prefix[:]), reader), previous)
		if err != nil {
			failures <- err
			return
		}
		previous = &frame
		select {
		case states <- frame:
		case <-cancelled:
			return
		}
	}
}
