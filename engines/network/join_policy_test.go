package network

import (
	"bytes"
	"encoding/binary"
	"io"
	"reflect"
	"strings"
	"testing"
	"time"
)

// These tests exercise only input and state policy; they never start a process or inspect the host network.
func TestJoinPolicy(t *testing.T) {
	t.Run("roles-are-disjoint-and-strict", func(t *testing.T) {
		for _, command := range []string{"join-v1", "locate-v1"} {
			args, err := parseJoinHelperArgs([]string{command})
			if err != nil || args.role != command {
				t.Fatalf("fixed role rejected: %v", err)
			}
		}
		args, err := parseJoinHelperArgs([]string{"serve-join-v1", "123", "0123456789abcdef0123456789abcdef", "18446744073709551615"})
		if err != nil || args.brokerPID != 123 || args.brokerCreated != ^uint64(0) {
			t.Fatalf("serve role lost fixed identity: %v", err)
		}
		for _, args := range [][]string{{"join-v1", "extra"}, {"locate-v1", "extra"}, {"serve-join-v1", "01", "0123456789abcdef0123456789abcdef", "1"}, {"probe-v1"}} {
			if _, err := parseJoinHelperArgs(args); err == nil {
				t.Fatal("invalid join role accepted")
			}
		}
	})
	t.Run("stdin-toml-is-fixed-and-has-no-address-or-management-port", func(t *testing.T) {
		config, err := joinCoreConfig(testJoinMaterial(), "01234567-89ab-4def-8123-456789abcdef")
		if err != nil {
			t.Fatalf("valid material rejected: %v", err)
		}
		for _, required := range []string{"dhcp = true", "listeners = [\"tcp://0.0.0.0:0\", \"udp://0.0.0.0:0\"]", "private_mode = true", "enable_ipv6 = false", "accept_dns = false", "disable_upnp = true", "network_secret = \"" + testJoinSecret + "\""} {
			if !bytes.Contains(config, []byte(required)) {
				t.Fatalf("missing fixed policy: %s", required)
			}
		}
		for _, forbidden := range []string{"ipv4 =", "rpc_portal", "vpn_portal", "config_server", "socks5_portal"} {
			if bytes.Contains(config, []byte(forbidden)) {
				t.Fatalf("unexpected configurable capability: %s", forbidden)
			}
		}
		bad := testJoinMaterial()
		bad.networkSecret = "private-marker"
		if config, err := joinCoreConfig(bad, "01234567-89ab-4def-8123-456789abcdef"); err == nil || len(config) != 0 || strings.Contains(err.Error(), "private-marker") {
			t.Fatal("invalid material accepted or leaked")
		}
	})
	t.Run("both-private-peers-reach-core-for-direct-and-relayed-paths", func(t *testing.T) {
		material := testJoinMaterial()
		material.bootstrapPeers = []string{"udp://direct.example.test:11010", "tcp://relay.example.test:11010"}
		config, err := joinCoreConfig(material, "01234567-89ab-4def-8123-456789abcdef")
		if err != nil || bytes.Count(config, []byte("[[peer]]")) != 2 {
			t.Fatal("missing bootstrap peers")
		}
		for _, peer := range material.bootstrapPeers {
			if !bytes.Contains(config, []byte("uri = \""+peer+"\"")) {
				t.Fatal("bootstrap peer lost")
			}
		}
	})
	t.Run("core-environment-is-a-small-allowlist", func(t *testing.T) {
		got := joinCoreEnvironment([]string{"PATH=evil", "ET_NETWORK_SECRET=private-marker", "et_flags=evil", "RUST_LOG=debug", "RUST_BACKTRACE=full", "EASYTIER_LOG=trace", "SystemRoot=C:\\Windows", "WINDIR=C:\\Windows", "TEMP=evil", "ComSpec=evil"})
		if !reflect.DeepEqual(got, []string{"SystemRoot=C:\\Windows", "WINDIR=C:\\Windows"}) {
			t.Fatalf("uncontrolled environment inherited: %v", got)
		}
	})
	t.Run("projection-age-is-from-source-tick", func(t *testing.T) {
		frame := joinStateFrame{tick: 100, luid: 456, status: joinStateReady}
		if !joinProjectionFresh(frame, 3100) || joinProjectionFresh(frame, 3101) || joinProjectionFresh(frame, 99) {
			t.Fatal("source tick age was extended or future projection accepted")
		}
	})
	t.Run("observed-projection-loss-fails-but-initial-dhcp-waits", func(t *testing.T) {
		frame := joinStateFrame{tick: 100, luid: 456, status: joinStateReady}
		if ready, failure := joinProjectionOutcome(nil, 10000, "", nil, false); ready || failure != "" {
			t.Fatal("first no-NIC DHCP wait became a failure")
		}
		if ready, failure := joinProjectionOutcome(&frame, 3100, "10.126.126.4", nil, false); !ready || failure != "" {
			t.Fatal("fresh observed address rejected")
		}
		if ready, failure := joinProjectionOutcome(&frame, 3101, "10.126.126.4", nil, false); ready || failure != "address-lost" {
			t.Fatal("stale observed projection did not fail")
		}
		if ready, failure := joinProjectionOutcome(&frame, 101, "", nil, false); ready || failure != "" {
			t.Fatal("initial OS DAD wait did not remain waiting")
		}
		if ready, failure := joinProjectionOutcome(&frame, 101, "", nil, true); ready || failure != "address-lost" {
			t.Fatal("missing published address did not fail")
		}
		if ready, failure := joinProjectionOutcome(&frame, 101, "10.126.126.4", io.ErrUnexpectedEOF, false); ready || failure != "address-lost" {
			t.Fatal("OS sample failure did not fail")
		}
		frame.status = joinStateCreated
		if ready, failure := joinProjectionOutcome(&frame, 101, "", nil, false); ready || failure != "" {
			t.Fatal("created-only identity became address readiness")
		}
	})
	t.Run("broker-status-is-bounded-canonical-and-hides-core-identity", func(t *testing.T) {
		address := "10.126.126.4"
		frame := joinBrokerFrame{Version: 1, Status: "ready", Sequence: 1, Address: &address}
		var wire bytes.Buffer
		if err := writeJoinBrokerFrame(&wire, frame); err != nil {
			t.Fatal(err)
		}
		want := `{"version":1,"status":"ready","sequence":1,"address":"10.126.126.4","error":null}`
		if string(wire.Bytes()[4:]) != want || binary.LittleEndian.Uint32(wire.Bytes()[:4]) != uint32(len(want)) {
			t.Fatalf("unexpected canonical broker wire: %s", wire.Bytes()[4:])
		}
		got, err := readJoinBrokerFrame(bytes.NewReader(wire.Bytes()), 0)
		if err != nil || !reflect.DeepEqual(got, frame) {
			t.Fatalf("valid broker frame failed roundtrip: %v", err)
		}
		wire.Reset()
		if err := writeJoinBrokerFrame(&wire, frame); err != nil {
			t.Fatal(err)
		}
		if _, err := readJoinBrokerFrame(&wire, 1); err == nil {
			t.Fatal("repeated status sequence accepted")
		}
		for _, body := range []string{strings.TrimSuffix(want, "}") + `,"secret":"private-marker"}`, strings.Replace(want, `"ready"`, `"arbitrary"`, 1), strings.Replace(want, `"error":null`, `"error":"private-marker"`, 1), strings.Replace(want, `"sequence":1`, `"sequence":0`, 1), strings.Replace(want, `"ready"`, `"waiting"`, 1), strings.Replace(want, `{`, `{"version":1,`, 1)} {
			if _, err := readJoinBrokerFrame(bytes.NewReader(joinWire(body)), 0); err == nil || strings.Contains(err.Error(), "private-marker") {
				t.Fatal("invalid broker state accepted or leaked")
			}
		}
		if _, err := readJoinBrokerFrame(bytes.NewReader(joinWire(strings.Replace(want, `,"error":null`, "", 1))), 0); err == nil {
			t.Fatal("missing required status field accepted")
		}
	})
	t.Run("frame-deadline-is-absolute-across-fragments", func(t *testing.T) {
		start := time.Unix(100, 0)
		deadline := joinFrameDeadline(start)
		if deadline != start.Add(5*time.Second) || !joinFrameExpired(deadline, start.Add(5*time.Second)) || joinFrameExpired(deadline, start.Add(4999*time.Millisecond)) {
			t.Fatal("frame budget is not an absolute five seconds")
		}
	})
	t.Run("incomplete-fragments-cannot-reset-live-frame-budget", func(t *testing.T) {
		reader, writer := io.Pipe()
		defer reader.Close()
		defer writer.Close()
		go func() {
			for _, value := range joinWire(`{"version":1,"action":"leave"}`) {
				if _, err := writer.Write([]byte{value}); err != nil {
					return
				}
				time.Sleep(time.Millisecond)
			}
		}()
		if _, err := readJoinControlWithin(reader, 0, time.Now().Add(10*time.Millisecond), nil); err != errJoinTimeout {
			t.Fatalf("slow fragments extended the deadline: %v", err)
		}
	})
	t.Run("status-pump-coalesces-and-ends-with-fixed-terminal-state", func(t *testing.T) {
		var wire bytes.Buffer
		pump := newJoinStatusPump(&wire)
		if err := pump.finish("protocol"); err != nil {
			t.Fatal(err)
		}
		var previous uint64
		for wire.Len() > 0 {
			frame, err := readJoinBrokerFrame(&wire, previous)
			if err != nil {
				t.Fatal(err)
			}
			previous = frame.Sequence
			if wire.Len() == 0 && (frame.Status != "failed" || frame.Error == nil || *frame.Error != "protocol") {
				t.Fatal("earlier failure became successful stop")
			}
		}
		if previous == 0 {
			t.Fatal("terminal state not emitted")
		}
	})
	t.Run("broker-cancellation-before-auth-does-not-wait-for-blocked-setup", func(t *testing.T) {
		stop := &joinStopSignal{done: make(chan struct{}), reason: "timeout"}
		close(stop.done)
		if failure := waitJoinBrokerSession(make(chan string), make(chan struct{}), stop, nil, time.Millisecond); failure != "timeout" {
			t.Fatalf("blocked setup delayed or replaced cancellation: %s", failure)
		}
	})
	t.Run("broker-cancellation-after-auth-waits-for-cleanup", func(t *testing.T) {
		stop := &joinStopSignal{done: make(chan struct{}), reason: "protocol"}
		close(stop.done)
		authenticated := make(chan struct{})
		close(authenticated)
		done := make(chan string, 1)
		done <- "cleanup-unconfirmed"
		if failure := waitJoinBrokerSession(done, authenticated, stop, nil, time.Millisecond); failure != "cleanup-unconfirmed" {
			t.Fatalf("cleanup failure was lost: %s", failure)
		}
		if failure := waitJoinBrokerSession(make(chan string), authenticated, stop, nil, time.Millisecond); failure != "cleanup-unconfirmed" {
			t.Fatalf("cleanup timeout became success: %s", failure)
		}
	})
	t.Run("broker-never-turns-earlier-input-failure-into-success", func(t *testing.T) {
		stop := &joinStopSignal{done: make(chan struct{}), reason: "protocol"}
		close(stop.done)
		authenticated := make(chan struct{})
		close(authenticated)
		done := make(chan string, 1)
		done <- ""
		if failure := waitJoinBrokerSession(done, authenticated, stop, nil, time.Millisecond); failure != "protocol" {
			t.Fatalf("earlier input failure became success: %s", failure)
		}
	})
}
