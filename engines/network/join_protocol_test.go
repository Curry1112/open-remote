package network

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"reflect"
	"strings"
	"testing"
)

var testJoinSecret = strings.Repeat("A", 43)

func testJoinMaterial() joinControlFrame {
	return joinControlFrame{
		action:         joinControlJoin,
		networkName:    "private_net-1",
		networkSecret:  testJoinSecret,
		bootstrapPeers: []string{"tcp://bootstrap.example.test:11010", "udp://[2001:db8::1]:11011"},
	}
}

func joinWire(body string) []byte {
	frame := make([]byte, 4+len(body))
	binary.LittleEndian.PutUint32(frame, uint32(len(body)))
	copy(frame[4:], body)
	return frame
}

func TestJoinProtocol(t *testing.T) {
	t.Run("control-join-valid", func(t *testing.T) {
		frame := joinWire(`{"version":1,"action":"join","networkName":"private_net-1","networkSecret":"` + testJoinSecret + `","bootstrapPeers":["tcp://bootstrap.example.test:11010","udp://[2001:db8::1]:11011"]}`)
		got, err := parseJoinControlFrame(frame[4:], 0)
		if err != nil || !reflect.DeepEqual(got, testJoinMaterial()) {
			t.Fatalf("valid join rejected: name=%v secret=%v peers=%v err=%v", validJoinName("private_net-1"), validJoinSecret(testJoinSecret), validBootstrapPeers([]string{"tcp://bootstrap.example.test:11010", "udp://[2001:db8::1]:11011"}), err)
		}
	})

	t.Run("control-heartbeat-leave-and-monotonicity", func(t *testing.T) {
		got, err := parseJoinControlFrame([]byte(`{"version":1,"action":"heartbeat","sequence":9}`), 8)
		if err != nil || got.action != joinControlHeartbeat || got.sequence != 9 {
			t.Fatalf("valid heartbeat rejected: %v", err)
		}
		if _, err := parseJoinControlFrame([]byte(`{"version":1,"action":"heartbeat","sequence":8}`), 8); err == nil {
			t.Fatal("repeated heartbeat accepted")
		}
		got, err = parseJoinControlFrame([]byte(`{"version":1,"action":"leave"}`), 0)
		if err != nil || got.action != joinControlLeave {
			t.Fatalf("valid leave rejected: %v", err)
		}
	})

	t.Run("bootstrap-uppercase-scheme-retains-valid-uri", func(t *testing.T) {
		body := `{"version":1,"action":"join","networkName":"private_net-1","networkSecret":"` + testJoinSecret + `","bootstrapPeers":["UDP://[::1]:65535"]}`
		frame, err := parseJoinControlFrame([]byte(body), 0)
		if err != nil || !reflect.DeepEqual(frame.bootstrapPeers, []string{"UDP://[::1]:65535"}) {
			t.Fatalf("valid uppercase bootstrap scheme rejected: %v", err)
		}
		var wire bytes.Buffer
		if err := writeJoinControlFrame(&wire, frame); err != nil {
			t.Fatal(err)
		}
		if _, err := readJoinControlFrame(&wire, 0); err != nil {
			t.Fatalf("uppercase URI did not survive protocol roundtrip: %v", err)
		}
	})

	t.Run("control-rejects-malformed-and-sensitive-extras", func(t *testing.T) {
		valid := `{"version":1,"action":"join","networkName":"private_net-1","networkSecret":"` + testJoinSecret + `","bootstrapPeers":["tcp://bootstrap.example.test:11010"]}`
		invalid := map[string]string{
			"empty": "", "array": "[]", "missing": `{}`, "version-zero": strings.Replace(valid, `"version":1`, `"version":0`, 1),
			"version-float":       strings.Replace(valid, `"version":1`, `"version":1.0`, 1),
			"duplicate":           strings.Replace(valid, `{`, `{"version":1,`, 1),
			"escaped-duplicate":   strings.Replace(valid, `"version":1`, `"\u0076ersion":1,"version":1`, 1),
			"unknown-secret-copy": strings.TrimSuffix(valid, `}`) + `,"extra":"` + testJoinSecret + `"}`,
			"unknown-config":      strings.TrimSuffix(valid, `}`) + `,"config":{}}`,
			"wrong-action":        strings.Replace(valid, `"join"`, `"start"`, 1),
			"missing-material":    `{"version":1,"action":"join"}`,
			"leave-extra":         `{"version":1,"action":"leave","secret":"` + testJoinSecret + `"}`,
			"heartbeat-zero":      `{"version":1,"action":"heartbeat","sequence":0}`,
			"heartbeat-float":     `{"version":1,"action":"heartbeat","sequence":1.0}`,
			"heartbeat-overflow":  `{"version":1,"action":"heartbeat","sequence":9007199254740992}`,
			"invalid-utf8":        string([]byte(`{"version":1,"action":"x`)) + string([]byte{0xff}) + `"}`,
			"trailing-json":       valid + `{}`,
		}
		for name, body := range invalid {
			t.Run(name, func(t *testing.T) {
				_, err := parseJoinControlFrame([]byte(body), 0)
				if err == nil || err.Error() != "invalid join protocol" || strings.Contains(err.Error(), testJoinSecret) {
					t.Fatalf("invalid control accepted or sensitive input leaked: %v", err)
				}
			})
		}
	})

	t.Run("control-join-material-boundaries", func(t *testing.T) {
		valid := `{"version":1,"action":"join","networkName":"private_net-1","networkSecret":"` + testJoinSecret + `","bootstrapPeers":["tcp://bootstrap.example.test:11010"]}`
		invalid := map[string]string{
			"empty-name":          strings.Replace(valid, `"private_net-1"`, `""`, 1),
			"default-name":        strings.Replace(valid, `"private_net-1"`, `"DEFAULT"`, 1),
			"unicode-name":        strings.Replace(valid, `"private_net-1"`, `"私网"`, 1),
			"long-name":           strings.Replace(valid, `"private_net-1"`, `"`+strings.Repeat("a", 65)+`"`, 1),
			"bad-secret":          strings.Replace(valid, testJoinSecret, "not-a-secret", 1),
			"padded-secret":       strings.Replace(valid, testJoinSecret, testJoinSecret+"=", 1),
			"too-many-peers":      strings.TrimSuffix(valid, `]}`) + `,"udp://peer.example.test:11011","tcp://third.example.test:11012"]}`,
			"peer-no-port":        strings.Replace(valid, "bootstrap.example.test:11010", "bootstrap.example.test", 1),
			"peer-bad-scheme":     strings.Replace(valid, "tcp://", "http://", 1),
			"peer-userinfo":       strings.Replace(valid, "tcp://bootstrap", "tcp://user@bootstrap", 1),
			"peer-empty-userinfo": strings.Replace(valid, "tcp://bootstrap", "tcp://@bootstrap", 1),
			"peer-path":           strings.Replace(valid, "11010", "11010/", 1),
			"peer-query":          strings.Replace(valid, "11010", "11010?x", 1),
			"peer-fragment":       strings.Replace(valid, "11010", "11010#x", 1),
			"peer-port-zero":      strings.Replace(valid, "11010", "0", 1),
			"peer-port-overflow":  strings.Replace(valid, "11010", "65536", 1),
			"peer-raw-space":      strings.Replace(valid, "bootstrap.example.test", "bootstrap .example.test", 1),
		}
		for name, body := range invalid {
			t.Run(name, func(t *testing.T) {
				if _, err := parseJoinControlFrame([]byte(body), 0); err == nil || err.Error() != "invalid join protocol" {
					t.Fatalf("invalid bootstrap material accepted or untrusted text leaked: %v", err)
				}
			})
		}
	})

	t.Run("state-valid-and-stale-rejection", func(t *testing.T) {
		body := []byte(`{"version":1,"runId":"0123456789abcdef0123456789abcdef","status":"ready","nicGeneration":2,"sequence":8,"tick":90,"luid":456}`)
		got, err := parseJoinStateFrame(body, nil)
		if err != nil || got.runID != "0123456789abcdef0123456789abcdef" || got.nicGeneration != 2 || got.sequence != 8 || got.tick != 90 || got.luid != 456 {
			t.Fatalf("valid state rejected: %v", err)
		}
		previous := &joinStateFrame{runID: got.runID, status: joinStateReady, nicGeneration: 2, sequence: 7, tick: 89, luid: 456}
		if _, err := parseJoinStateFrame(body, previous); err != nil {
			t.Fatalf("forward state rejected: %v", err)
		}
		for name, older := range map[string]string{
			"old-run":                         strings.Replace(string(body), got.runID, "fedcba9876543210fedcba9876543210", 1),
			"old-generation":                  strings.Replace(string(body), `"nicGeneration":2`, `"nicGeneration":1`, 1),
			"repeated-sequence":               strings.Replace(string(body), `"sequence":8`, `"sequence":7`, 1),
			"old-tick":                        strings.Replace(string(body), `"tick":90`, `"tick":88`, 1),
			"same-generation-different-luid":  strings.Replace(string(body), `"luid":456`, `"luid":457`, 1),
			"ready-cannot-regress-to-created": strings.Replace(string(body), `"ready"`, `"created"`, 1),
		} {
			t.Run(name, func(t *testing.T) {
				if _, err := parseJoinStateFrame([]byte(older), previous); err == nil {
					t.Fatal("stale state accepted")
				}
			})
		}
	})

	t.Run("state-rejects-invalid-shape-values-and-payloads", func(t *testing.T) {
		valid := `{"version":1,"runId":"0123456789abcdef0123456789abcdef","status":"ready","nicGeneration":2,"sequence":8,"tick":90,"luid":456}`
		invalid := map[string]string{
			"missing": `{}`, "duplicate": strings.Replace(valid, `{`, `{"version":1,`, 1),
			"unknown":           strings.TrimSuffix(valid, `}`) + `,"log":"` + testJoinSecret + `"}`,
			"wrong-status":      strings.Replace(valid, `"ready"`, `"failed"`, 1),
			"empty-run-id":      strings.Replace(valid, "0123456789abcdef0123456789abcdef", "", 1),
			"bad-run-id":        strings.Replace(valid, "0123456789abcdef0123456789abcdef", "0123456789abcdef0123456789ABCDEf", 1),
			"negative-sequence": strings.Replace(valid, `"sequence":8`, `"sequence":-1`, 1),
			"float-tick":        strings.Replace(valid, `"tick":90`, `"tick":90.0`, 1),
			"overflow-luid":     strings.Replace(valid, `"luid":456`, `"luid":18446744073709551616`, 1),
			"zero-generation":   strings.Replace(valid, `"nicGeneration":2`, `"nicGeneration":0`, 1),
			"zero-luid":         strings.Replace(valid, `"luid":456`, `"luid":0`, 1),
			"secret":            strings.TrimSuffix(valid, `}`) + `,"networkSecret":"` + testJoinSecret + `"}`,
			"trailing":          valid + ` {}`,
		}
		for name, body := range invalid {
			t.Run(name, func(t *testing.T) {
				if _, err := parseJoinStateFrame([]byte(body), nil); err == nil || err.Error() != "invalid join protocol" || strings.Contains(err.Error(), testJoinSecret) {
					t.Fatalf("invalid state accepted or sensitive input leaked: %v", err)
				}
			})
		}
	})

	t.Run("luid-retains-all-64-bits-in-private-core-protocol", func(t *testing.T) {
		frame := joinStateFrame{runID: "0123456789abcdef0123456789abcdef", status: joinStateReady, nicGeneration: 1, sequence: 1, tick: 1, luid: ^uint64(0)}
		var wire bytes.Buffer
		if err := writeJoinStateFrame(&wire, frame); err != nil {
			t.Fatalf("full-width LUID rejected: %v", err)
		}
		got, err := readJoinStateFrame(&wire, nil)
		if err != nil || got.luid != ^uint64(0) {
			t.Fatalf("full-width LUID lost: %v", err)
		}
	})

	t.Run("created-tracks-cleanup-identity-before-ready", func(t *testing.T) {
		body := `{"version":1,"runId":"0123456789abcdef0123456789abcdef","status":"created","nicGeneration":2,"sequence":8,"tick":90,"luid":456}`
		created, err := parseJoinStateFrame([]byte(body), nil)
		if err != nil || created.status != "created" {
			t.Fatalf("created identity rejected: %v", err)
		}
		ready := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(body, `"created"`, `"ready"`), `"sequence":8`, `"sequence":9`), `"tick":90`, `"tick":91`)
		if _, err := parseJoinStateFrame([]byte(ready), &created); err != nil {
			t.Fatalf("same-generation created to ready rejected: %v", err)
		}
		created.status = joinStateRevoked
		if _, err := parseJoinStateFrame([]byte(ready), &created); err == nil {
			t.Fatal("revoked generation became ready")
		}
	})

	t.Run("framing-is-little-endian-bounded-and-fragment-safe", func(t *testing.T) {
		control := testJoinMaterial()
		var wire bytes.Buffer
		if err := writeJoinControlFrame(&wire, control); err != nil {
			t.Fatalf("write control: %v", err)
		}
		length := binary.LittleEndian.Uint32(wire.Bytes()[:4])
		if int(length) != wire.Len()-4 {
			t.Fatal("control length prefix is not little-endian body length")
		}
		got, err := readJoinControlFrame(oneByteReader{reader: bytes.NewReader(wire.Bytes())}, 0)
		if err != nil || !reflect.DeepEqual(got, control) {
			t.Fatalf("fragmented control frame failed: %v", err)
		}

		state := joinStateFrame{runID: "0123456789abcdef0123456789abcdef", status: joinStateReady, nicGeneration: 1, sequence: 1, tick: 10, luid: 456}
		wire.Reset()
		if err := writeJoinStateFrame(&wire, state); err != nil {
			t.Fatalf("write state: %v", err)
		}
		gotState, err := readJoinStateFrame(oneByteReader{reader: bytes.NewReader(wire.Bytes())}, nil)
		if err != nil || !reflect.DeepEqual(gotState, state) {
			t.Fatalf("fragmented state frame failed: %v", err)
		}
	})

	t.Run("oversized-prefix-is-rejected-before-body-read", func(t *testing.T) {
		for _, limit := range []uint32{4097, ^uint32(0)} {
			var prefix [4]byte
			binary.LittleEndian.PutUint32(prefix[:], limit)
			reader := &countingReader{reader: bytes.NewReader(prefix[:])}
			if _, err := readJoinControlFrame(reader, 0); err == nil || reader.reads != 1 {
				t.Fatalf("oversized control frame not bounded: reads=%d err=%v", reader.reads, err)
			}
		}
		var prefix [4]byte
		binary.LittleEndian.PutUint32(prefix[:], 513)
		reader := &countingReader{reader: bytes.NewReader(prefix[:])}
		if _, err := readJoinStateFrame(reader, nil); err == nil || reader.reads != 1 {
			t.Fatalf("oversized state frame not bounded: reads=%d err=%v", reader.reads, err)
		}
	})

	t.Run("read-errors-and-short-writes", func(t *testing.T) {
		if _, err := readJoinControlFrame(bytes.NewReader([]byte{1, 0}), 0); !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatalf("partial prefix error lost: %v", err)
		}
		if err := writeJoinControlFrame(shortJoinWriter{}, testJoinMaterial()); !errors.Is(err, io.ErrShortWrite) {
			t.Fatalf("short write error lost: %v", err)
		}
	})
}

type oneByteReader struct{ reader io.Reader }

func (r oneByteReader) Read(data []byte) (int, error) { return r.reader.Read(data[:min(len(data), 1)]) }

type countingReader struct {
	reader io.Reader
	reads  int
}

func (r *countingReader) Read(data []byte) (int, error) {
	r.reads++
	return r.reader.Read(data)
}

type shortJoinWriter struct{}

func (shortJoinWriter) Write(data []byte) (int, error) { return len(data) - 1, nil }

func TestJoinProtocolFrameBodiesAreStrictJSON(t *testing.T) {
	for _, body := range []string{
		`{"version":1,"action":"leave","action":"join"}`,
		`{"version":1,"action":"leave","\u0061ction":"join"}`,
		`{"version":1,"action":"leave"}null`,
	} {
		if _, err := parseJoinControlFrame([]byte(body), 0); err == nil {
			t.Fatalf("non-strict JSON accepted: %s", body)
		}
	}
}
