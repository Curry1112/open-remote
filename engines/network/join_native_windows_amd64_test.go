//go:build network_setup

package network

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// This test installs and starts the real native payload only inside the disposable hosted fixture guard.
func TestJoinNative(t *testing.T) {
	programFiles, target, _ := fixtureGuard(t)
	if err := Install(); err != nil {
		t.Fatal("cannot install the current protected join fixture")
	}
	t.Cleanup(func() {
		if err := Uninstall(); err != nil {
			t.Error("preserving changed join fixture installation")
		}
	})
	f := &helperFixtureSuite{programFiles: programFiles, target: target}
	t.Run("protected-locate", func(t *testing.T) {
		process := f.start(t, exec.Command(filepath.Join(target, "network-helper.exe"), "locate-v1"))
		process.wait(t, true)
		want := `{"version":1,"path":` + strconv.Quote(filepath.Join(target, "network-helper.exe")) + "}\n"
		if process.stdout.String() != want || process.stderr.Len() != 0 {
			t.Fatal("protected locator did not return its canonical fixed path")
		}
	})
	t.Run("broker-cancel-before-auth", func(t *testing.T) {
		var input bytes.Buffer
		if writeJoinControlFrame(&input, joinNativeMaterial()) != nil || writeJoinControlFrame(&input, joinControlFrame{action: joinControlLeave}) != nil {
			t.Fatal("cannot encode owned cancellation input")
		}
		command := exec.Command(filepath.Join(target, "network-helper.exe"), "join-v1")
		command.Stdin = &input
		start := time.Now()
		process := f.start(t, command)
		process.wait(t, true)
		if time.Since(start) > 8*time.Second {
			t.Fatal("pre-auth cancellation waited for native setup")
		}
		var sequence uint64
		var terminal joinBrokerFrame
		for process.stdout.Len() > 0 {
			frame, err := readJoinBrokerFrame(&process.stdout, sequence)
			if err != nil || frame.Status == "ready" {
				t.Fatal("cancelled broker emitted an invalid or ready state")
			}
			sequence, terminal = frame.Sequence, frame
		}
		if terminal.Status != "stopped" || process.stderr.Len() != 0 {
			t.Fatal("pre-auth cancellation did not finish cleanly")
		}
	})
	t.Run("no-peer-waits-and-leave-is-honest", func(t *testing.T) {
		created, err := helperProcessCreated(windows.CurrentProcess())
		if err != nil {
			t.Fatal("cannot bind the actual test broker creation time")
		}
		suffix := f.suffix(t)
		process := f.start(t, exec.Command(filepath.Join(target, "network-helper.exe"), "serve-join-v1", strconv.Itoa(os.Getpid()), suffix, strconv.FormatUint(created, 10)))
		pipe, err := openJoinHelperPipe(process.process, suffix, time.Now().Add(10*time.Second))
		if err != nil {
			t.Fatalf("join helper authentication failed: %v", err)
		}
		defer pipe.Close()
		if pipe.SetWriteDeadline(joinFrameDeadline(time.Now())) != nil || writeJoinControlFrame(pipe, joinNativeMaterial()) != nil {
			t.Fatal("cannot deliver private no-peer material")
		}
		var sequence uint64
		for heartbeat := uint64(1); heartbeat <= 6; heartbeat++ {
			time.Sleep(time.Second)
			if pipe.SetReadDeadline(time.Now().Add(5*time.Second)) != nil {
				t.Fatal("cannot bound no-peer status read")
			}
			state, err := readJoinBrokerFrame(pipe, sequence)
			if err != nil || state.Status != "waiting" || state.Address != nil {
				t.Fatalf("no-peer join did not remain waiting: %s %v", state.Status, err)
			}
			sequence = state.Sequence
			if pipe.SetWriteDeadline(joinFrameDeadline(time.Now())) != nil || writeJoinControlFrame(pipe, joinControlFrame{action: joinControlHeartbeat, sequence: heartbeat}) != nil {
				t.Fatal("cannot deliver no-peer heartbeat")
			}
		}
		if pipe.SetWriteDeadline(joinFrameDeadline(time.Now())) != nil || writeJoinControlFrame(pipe, joinControlFrame{action: joinControlLeave}) != nil {
			t.Fatal("cannot leave the owned no-peer instance")
		}
		deadline := time.Now().Add(25 * time.Second)
		for {
			if pipe.SetReadDeadline(deadline) != nil {
				t.Fatal("cannot bound cleanup observation")
			}
			state, err := readJoinBrokerFrame(pipe, sequence)
			if err != nil || state.Status == "ready" {
				t.Fatalf("owned no-peer cleanup lost its terminal result: %v", err)
			}
			sequence = state.Sequence
			if state.Status == "waiting" {
				continue
			}
			if state.Status != "stopped" && (state.Status != "failed" || state.Error == nil || *state.Error != "cleanup-unconfirmed") {
				t.Fatal("no-peer cleanup invented an unrelated failure or success")
			}
			process.wait(t, state.Status == "stopped")
			if process.stdout.Len() != 0 {
				t.Fatal("helper leaked private output to stdout")
			}
			break
		}
	})
	t.Run("core-is-owned-by-kill-on-close-job", func(t *testing.T) {
		payload, err := OpenInstalled()
		if err != nil {
			t.Fatal("cannot validate protected core payload")
		}
		defer payload.Close()
		core, err := startJoinCore(payload, joinNativeMaterial(), nil)
		if err != nil {
			t.Fatalf("cannot start no-peer core: %v", err)
		}
		defer stopJoinCore(core, nil)
		control := f.child(t, 0)
		defer control.stop(t)
		var assigned int32
		result, _, callErr := windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob").Call(uintptr(core.process), uintptr(core.job), uintptr(unsafe.Pointer(&assigned)))
		if result == 0 || assigned == 0 || helperProcessLive(core.process) != nil {
			t.Fatalf("live core is not inside its own Job: %v", callErr)
		}
		if err := windows.CloseHandle(core.job); err != nil {
			t.Fatal("cannot close the owned Job")
		}
		core.job = 0
		state, err := windows.WaitForSingleObject(core.process, 5000)
		if err != nil || state != windows.WAIT_OBJECT_0 || helperProcessLive(control.process) != nil {
			t.Fatal("Job close did not kill only its owned core")
		}
	})
	t.Run("private-state-writer-is-overlapped-and-bounded", func(t *testing.T) {
		reader, writer, err := createJoinCoreStatePipe()
		if err != nil {
			t.Fatal("cannot create the real private projection pipe")
		}
		defer reader.Close()
		defer writer.Close()
		if err := writer.SetWriteDeadline(time.Now().Add(25 * time.Millisecond)); err != nil {
			t.Fatal("private core writer does not support a write deadline")
		}
		written, err := writer.Write(make([]byte, 8192))
		if !errors.Is(err, os.ErrDeadlineExceeded) || written == 8192 {
			t.Fatal("unconsumed private projection write escaped its deadline")
		}
	})
}

func joinNativeMaterial() joinControlFrame {
	material := testJoinMaterial()
	material.bootstrapPeers = []string{"tcp://127.0.0.1:9"}
	return material
}
