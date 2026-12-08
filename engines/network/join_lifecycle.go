package network

import (
	"errors"
	"io"
	"sync"
	"time"
)

type joinInputResult struct {
	frame joinControlFrame
	err   error
}

// One incomplete read may remain until the broker process exits; there is never a retry on the same stream.
func readJoinControlWithin(reader io.Reader, previous uint64, deadline time.Time, cancelled <-chan struct{}) (joinControlFrame, error) {
	result := make(chan joinInputResult, 1)
	go func() {
		frame, err := readJoinControlFrame(reader, previous)
		result <- joinInputResult{frame, err}
	}()
	remaining := time.Until(deadline)
	if remaining <= 0 {
		return joinControlFrame{}, errJoinTimeout
	}
	timer := time.NewTimer(remaining)
	defer timer.Stop()
	select {
	case value := <-result:
		if joinFrameExpired(deadline, time.Now()) {
			return joinControlFrame{}, errJoinTimeout
		}
		return value.frame, value.err
	case <-timer.C:
		return joinControlFrame{}, errJoinTimeout
	case <-cancelled:
		return joinControlFrame{}, io.EOF
	}
}

var errJoinTimeout = errors.New("join timeout")

type joinInputSupervisor struct {
	material <-chan joinInputResult
	stopped  <-chan string
}

type joinStopSignal struct {
	done   chan struct{}
	mu     sync.Mutex
	reason string
}

func watchJoinStop(source <-chan string, cancelled <-chan struct{}) *joinStopSignal {
	stop := &joinStopSignal{done: make(chan struct{})}
	go func() {
		select {
		case reason := <-source:
			stop.mu.Lock()
			stop.reason = reason
			stop.mu.Unlock()
			close(stop.done)
		case <-cancelled:
		}
	}()
	return stop
}

func (stop *joinStopSignal) failure() string {
	stop.mu.Lock()
	defer stop.mu.Unlock()
	return stop.reason
}

func waitJoinBrokerSession(completed <-chan string, authenticated <-chan struct{}, stop *joinStopSignal, outputFailed <-chan struct{}, cleanupBudget time.Duration) string {
	var failure string
	select {
	case failure = <-completed:
		if failure == "" {
			select {
			case <-stop.done:
				return stop.failure()
			default:
			}
		}
		return failure
	case <-stop.done:
		failure = stop.failure()
	case <-outputFailed:
		failure = "protocol"
	}
	select {
	case <-authenticated:
	default:
		return failure
	}
	timer := time.NewTimer(cleanupBudget)
	defer timer.Stop()
	select {
	case terminal := <-completed:
		if terminal != "" {
			return terminal
		}
		return failure
	case <-timer.C:
		return "cleanup-unconfirmed"
	}
}

func superviseJoinInput(reader io.Reader, cancelled <-chan struct{}) joinInputSupervisor {
	material := make(chan joinInputResult, 1)
	stopped := make(chan string, 1)
	go func() {
		first, err := readJoinControlWithin(reader, 0, joinFrameDeadline(time.Now()), cancelled)
		if err == nil && first.action != joinControlJoin {
			err = errJoinProtocol
		}
		material <- joinInputResult{first, err}
		if err != nil {
			return
		}
		var previous uint64
		for {
			frame, err := readJoinControlWithin(reader, previous, joinFrameDeadline(time.Now()), cancelled)
			if err != nil || frame.action != joinControlHeartbeat {
				reason := "protocol"
				if errors.Is(err, io.EOF) || err == nil && frame.action == joinControlLeave {
					reason = ""
				} else if errors.Is(err, errJoinTimeout) {
					reason = "timeout"
				}
				stopped <- reason
				return
			}
			previous = frame.sequence
		}
	}()
	return joinInputSupervisor{material, stopped}
}

type joinStatusPump struct {
	mu       sync.Mutex
	latest   joinBrokerFrame
	changed  chan struct{}
	done     chan struct{}
	failure  error
	terminal bool
}

func newJoinStatusPump(writer io.Writer) *joinStatusPump {
	pump := &joinStatusPump{latest: joinBrokerFrame{Version: 1, Status: "waiting"}, changed: make(chan struct{}, 1), done: make(chan struct{})}
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		var sequence uint64
		for {
			pump.mu.Lock()
			frame := pump.latest
			pump.mu.Unlock()
			sequence++
			frame.Sequence = sequence
			written := make(chan error, 1)
			go func() { written <- writeJoinBrokerFrame(writer, frame) }()
			timer := time.NewTimer(5 * time.Second)
			var err error
			select {
			case err = <-written:
			case <-timer.C:
				err = errJoinTimeout
			}
			timer.Stop()
			if err != nil || frame.Status == "stopped" || frame.Status == "failed" {
				pump.mu.Lock()
				pump.failure = err
				pump.mu.Unlock()
				close(pump.done)
				return
			}
			select {
			case <-pump.changed:
			case <-ticker.C:
			}
		}
	}()
	return pump
}

func (pump *joinStatusPump) finish(failure string) error {
	status := "stopped"
	if failure != "" {
		status = "failed"
	}
	pump.mu.Lock()
	if !pump.terminal {
		pump.terminal = true
		pump.latest = joinBrokerFrame{Version: 1, Status: status}
		if failure != "" {
			pump.latest.Error = &failure
		}
	}
	pump.mu.Unlock()
	select {
	case pump.changed <- struct{}{}:
	default:
	}
	<-pump.done
	pump.mu.Lock()
	defer pump.mu.Unlock()
	return pump.failure
}

func (pump *joinStatusPump) update(status string, address *string, failure string) {
	frame := joinBrokerFrame{Version: 1, Status: status, Address: address}
	if failure != "" {
		frame.Error = &failure
	}
	pump.mu.Lock()
	if pump.terminal {
		pump.mu.Unlock()
		return
	}
	pump.latest = frame
	pump.mu.Unlock()
	select {
	case pump.changed <- struct{}{}:
	default:
	}
}
