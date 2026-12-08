package network

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"strconv"
	"strings"
	"testing"
)

type helperProtocolWriterFunc func([]byte) (int, error)

func (write helperProtocolWriterFunc) Write(data []byte) (int, error) { return write(data) }

func TestHelperProtocol(t *testing.T) {
	hello := `{"version":1,"action":"hello"}`
	for name, data := range map[string]string{
		"canonical":  hello,
		"reordered":  `{"action":"hello","version":1}`,
		"whitespace": " \r\n" + hello + "\t",
		"escaped":    `{"version":1,"action":"hel\u006co"}`,
		"limit":      hello + strings.Repeat(" ", 256-len(hello)),
	} {
		t.Run("hello-valid-"+name, func(t *testing.T) {
			if err := parseHelperFrame([]byte(data), helperHello); err != nil {
				t.Fatalf("valid hello rejected: %v", err)
			}
		})
	}
	for name, data := range map[string]string{
		"empty": "", "null": "null", "array": "[]", "missing": `{}`,
		"missing-version": `{"action":"hello"}`, "missing-action": `{"version":1}`,
		"duplicate-version": `{"version":1,"version":1,"action":"hello"}`,
		"duplicate-action":  `{"version":1,"action":"hello","action":"hello"}`,
		"escaped-duplicate": `{"version":1,"\u0076ersion":1,"action":"hello"}`,
		"case-field":        `{"Version":1,"action":"hello"}`,
		"version-zero":      `{"version":0,"action":"hello"}`,
		"version-next":      `{"version":2,"action":"hello"}`,
		"version-float":     `{"version":1.0,"action":"hello"}`,
		"version-exponent":  `{"version":1e0,"action":"hello"}`,
		"version-string":    `{"version":"1","action":"hello"}`,
		"version-null":      `{"version":null,"action":"hello"}`,
		"version-bool":      `{"version":true,"action":"hello"}`,
		"action-null":       `{"version":1,"action":null}`,
		"action-number":     `{"version":1,"action":1}`,
		"action-case":       `{"version":1,"action":"Hello"}`,
		"action-start":      `{"version":1,"action":"start"}`,
		"action-exit":       `{"version":1,"action":"exit"}`,
		"secret":            `{"version":1,"action":"hello","secret":"private-marker"}`,
		"config":            `{"version":1,"action":"hello","config":{}}`,
		"path":              `{"version":1,"action":"hello","path":"private-marker"}`,
		"sid":               `{"version":1,"action":"hello","sid":"private-marker"}`,
		"pid":               `{"version":1,"action":"hello","pid":1}`,
		"result":            `{"version":1,"result":"authenticated"}`,
		"trailing-json":     hello + `{}`, "trailing-junk": hello + "x",
		"truncated": hello[:len(hello)-1],
		"utf8":      `{"version":1,"action":"hell` + string([]byte{0xff}) + `o"}`,
		"oversize":  hello + strings.Repeat(" ", 257-len(hello)),
	} {
		t.Run("hello-reject-"+name, func(t *testing.T) {
			if err := parseHelperFrame([]byte(data), helperHello); err == nil || err.Error() != "invalid helper protocol" {
				t.Fatal("invalid hello was accepted or input leaked in its error")
			}
		})
	}

	suffix := "0123456789abcdef0123456789abcdef"
	t.Run("args-probe", func(t *testing.T) {
		got, err := parseHelperArgs([]string{"probe-v1"})
		if err != nil || got != (helperArguments{probe: true}) {
			t.Fatalf("fixed probe rejected: %v", err)
		}
	})
	for _, pid := range []uint32{1, 4294967295} {
		for _, created := range []uint64{1, 18446744073709551615} {
			t.Run("args-valid-"+strconv.FormatUint(uint64(pid), 10)+"-"+strconv.FormatUint(created, 10), func(t *testing.T) {
				got, err := parseHelperArgs([]string{"hello-v1", strconv.FormatUint(uint64(pid), 10), suffix, strconv.FormatUint(created, 10)})
				if err != nil || got != (helperArguments{brokerPID: pid, suffix: suffix, brokerCreated: created}) {
					t.Fatalf("valid args rejected or lost integer bits: %v", err)
				}
			})
		}
	}
	for name, args := range map[string][]string{
		"empty": nil, "missing": {"hello-v1", "1"},
		"probe-extra": {"probe-v1", "private-marker"}, "probe-case": {"Probe-v1"},
		"missing-creation": {"hello-v1", "1", suffix},
		"extra":            {"hello-v1", "1", suffix, "1", "private-marker"},
		"argv-zero":        {"helper.exe", "hello-v1", "1", suffix, "1"},
		"command":          {"start", "1", suffix, "1"}, "command-case": {"Hello-v1", "1", suffix, "1"},
		"zero": {"hello-v1", "0", suffix, "1"}, "overflow": {"hello-v1", "4294967296", suffix, "1"},
		"negative": {"hello-v1", "-1", suffix, "1"}, "plus": {"hello-v1", "+1", suffix, "1"},
		"leading-zero": {"hello-v1", "01", suffix, "1"}, "empty-pid": {"hello-v1", "", suffix, "1"},
		"space": {"hello-v1", " 1", suffix, "1"}, "trailing-space": {"hello-v1", "1 ", suffix, "1"},
		"float": {"hello-v1", "1.0", suffix, "1"}, "exponent": {"hello-v1", "1e0", suffix, "1"},
		"hex-pid": {"hello-v1", "0x1", suffix, "1"}, "unicode-pid": {"hello-v1", "１", suffix, "1"},
		"suffix-short":  {"hello-v1", "1", suffix[:31], "1"},
		"suffix-long":   {"hello-v1", "1", suffix + "0", "1"},
		"suffix-upper":  {"hello-v1", "1", strings.ToUpper(suffix), "1"},
		"suffix-nonhex": {"hello-v1", "1", "g" + suffix[1:], "1"},
		"suffix-space":  {"hello-v1", "1", " " + suffix[1:], "1"},
		"suffix-utf8":   {"hello-v1", "1", string([]byte{0xff}) + suffix[1:], "1"},
	} {
		t.Run("args-reject-"+name, func(t *testing.T) {
			got, err := parseHelperArgs(args)
			if err == nil || got != (helperArguments{}) || err.Error() != "invalid helper protocol" {
				t.Fatal("invalid args accepted or returned untrusted values")
			}
		})
	}
	for index, created := range []string{"", "0", "00", "01", "+1", "-1", "18446744073709551616", " 1", "1 ", "0x1", "1e3", "１"} {
		t.Run("creation-reject-"+strconv.Itoa(index), func(t *testing.T) {
			got, err := parseHelperArgs([]string{"hello-v1", "1", suffix, created})
			if err == nil || got != (helperArguments{}) || err.Error() != "invalid helper protocol" {
				t.Fatal("noncanonical creation time accepted or input leaked")
			}
		})
	}

	frames := []struct {
		name string
		kind helperFrame
		body string
	}{
		{"hello", helperHello, hello},
		{"authenticated", helperAuthenticated, `{"version":1,"result":"authenticated"}`},
		{"exit", helperExit, `{"version":1,"action":"exit"}`},
	}
	frameBytes := func(body string) []byte {
		data := make([]byte, 4+len(body))
		binary.LittleEndian.PutUint32(data, uint32(len(body)))
		copy(data[4:], body)
		return data
	}
	for _, frame := range frames {
		t.Run("frame-roundtrip-"+frame.name, func(t *testing.T) {
			var wire bytes.Buffer
			if err := writeHelperFrame(&wire, frame.kind); err != nil || !bytes.Equal(wire.Bytes(), frameBytes(frame.body)) {
				t.Fatalf("wrong fixed frame bytes: %v", err)
			}
			if err := readHelperFrame(&wire, frame.kind); err != nil || wire.Len() != 0 {
				t.Fatalf("frame roundtrip failed: %v", err)
			}
		})
		t.Run("frame-limit-"+frame.name, func(t *testing.T) {
			body := frame.body + strings.Repeat(" ", 256-len(frame.body))
			if err := readHelperFrame(bytes.NewReader(frameBytes(body)), frame.kind); err != nil {
				t.Fatalf("256-byte body rejected: %v", err)
			}
		})
		for _, expected := range frames {
			if frame.kind == expected.kind {
				continue
			}
			t.Run("frame-wrong-state-"+frame.name+"-as-"+expected.name, func(t *testing.T) {
				if err := readHelperFrame(bytes.NewReader(frameBytes(frame.body)), expected.kind); err == nil {
					t.Fatal("wrong-state frame accepted")
				}
			})
		}
		for name, body := range map[string]string{
			"version-float": strings.Replace(frame.body, `"version":1`, `"version":1.0`, 1),
			"version-null":  strings.Replace(frame.body, `"version":1`, `"version":null`, 1),
			"duplicate":     strings.Replace(frame.body, `{`, `{"version":1,`, 1),
			"unknown":       strings.Replace(frame.body, `{`, `{"secret":"private-marker",`, 1),
			"trailing":      frame.body + `{}`,
		} {
			t.Run("frame-reject-"+frame.name+"-"+name, func(t *testing.T) {
				if err := readHelperFrame(bytes.NewReader(frameBytes(body)), frame.kind); err == nil || err.Error() != "invalid helper protocol" {
					t.Fatal("invalid frame accepted or raw input leaked")
				}
			})
		}
	}
	for name, wire := range map[string][]byte{
		"zero": {0, 0, 0, 0}, "oversize": {1, 1, 0, 0},
		"huge": {255, 255, 255, 255}, "big-endian": {0, 0, 0, 27},
		"one-byte-invalid-json": frameBytes("1"),
		"invalid-utf8":          frameBytes(string([]byte{0xff})),
		"start":                 frameBytes(`{"version":1,"action":"start"}`),
	} {
		t.Run("wire-reject-"+name, func(t *testing.T) {
			if err := readHelperFrame(bytes.NewReader(wire), helperHello); err == nil || err.Error() != "invalid helper protocol" {
				t.Fatal("invalid wire accepted or read beyond bounded length")
			}
		})
	}
	for name, item := range map[string]struct {
		wire []byte
		err  error
	}{
		"empty":  {nil, io.EOF},
		"prefix": {[]byte{1, 0, 0}, io.ErrUnexpectedEOF},
		"body":   {frameBytes(hello)[:len(hello)], io.ErrUnexpectedEOF},
	} {
		t.Run("read-error-"+name, func(t *testing.T) {
			if err := readHelperFrame(bytes.NewReader(item.wire), helperHello); !errors.Is(err, item.err) {
				t.Fatalf("underlying read error lost: %v", err)
			}
		})
	}
	t.Run("frames-remain-separated", func(t *testing.T) {
		var wire bytes.Buffer
		for _, frame := range frames {
			wire.Write(frameBytes(frame.body))
		}
		for _, frame := range frames {
			if err := readHelperFrame(&wire, frame.kind); err != nil {
				t.Fatalf("frame boundary lost: %v", err)
			}
		}
		if wire.Len() != 0 {
			t.Fatal("unread wire bytes")
		}
	})
	for _, kind := range []helperFrame{0, 4, 255} {
		t.Run("frame-unknown-"+strconv.Itoa(int(kind)), func(t *testing.T) {
			var wire bytes.Buffer
			if err := writeHelperFrame(&wire, kind); err == nil || wire.Len() != 0 {
				t.Fatal("unknown outgoing frame emitted bytes")
			}
			if err := parseHelperFrame([]byte(hello), kind); err == nil {
				t.Fatal("unknown expected frame accepted")
			}
		})
	}
	for name, write := range map[string]helperProtocolWriterFunc{
		"error":         func([]byte) (int, error) { return 0, io.ErrClosedPipe },
		"partial-error": func([]byte) (int, error) { return 1, io.ErrClosedPipe },
		"short":         func(data []byte) (int, error) { return len(data) - 1, nil },
	} {
		t.Run("write-"+name, func(t *testing.T) {
			want := io.ErrClosedPipe
			if name == "short" {
				want = io.ErrShortWrite
			}
			if err := writeHelperFrame(write, helperHello); !errors.Is(err, want) {
				t.Fatalf("underlying write error lost: %v", err)
			}
		})
	}
	for kind, outcome := range map[helperOutcome]string{
		helperOutcomeAuthenticated: "authenticated", helperOutcomeDenied: "denied",
		helperOutcomeCancelled: "cancelled", helperOutcomeTimeout: "timeout", helperOutcomeUnavailable: "deployment-unavailable",
	} {
		t.Run("outcome-"+outcome, func(t *testing.T) {
			data, err := encodeHelperOutcome(kind)
			if err != nil || string(data) != `{"version":1,"outcome":"`+outcome+`"}` || len(data) > 256 {
				t.Fatalf("wrong fixed outcome: %v", err)
			}
		})
	}
	for _, kind := range []helperOutcome{0, 6, 255} {
		t.Run("outcome-reject-"+strconv.Itoa(int(kind)), func(t *testing.T) {
			data, err := encodeHelperOutcome(kind)
			if err == nil || len(data) != 0 || err.Error() != "invalid helper protocol" {
				t.Fatal("unknown outcome encoded or error contained caller data")
			}
		})
	}
}
