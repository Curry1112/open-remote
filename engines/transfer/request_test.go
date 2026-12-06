package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func validRequest(t *testing.T) request {
	t.Helper()
	return request{Mode: "receive", Path: t.TempDir(), Name: "report.bin", Size: 3,
		Secret: strings.Repeat("a", 48), Relay: relayConfig{Address: "127.0.0.1:9009", Password: "private-relay-password"}}
}

func requestJSON(t *testing.T, req request) string {
	t.Helper()
	data, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestReadRequestRejectsUntrustedParameters(t *testing.T) {
	cases := []struct {
		name   string
		change func(*request)
	}{
		{"mode", func(r *request) { r.Mode = "relay" }},
		{"relative path", func(r *request) { r.Path = "relative" }},
		{"missing path", func(r *request) { r.Path += string(os.PathSeparator) + "missing" }},
		{"traversal name", func(r *request) { r.Name = "../report.bin" }},
		{"Windows traversal", func(r *request) { r.Name = `..\report.bin` }},
		{"device name", func(r *request) { r.Name = "CON.txt" }},
		{"space before device extension", func(r *request) { r.Name = "CON .txt" }},
		{"superscript device", func(r *request) { r.Name = "LPT¹.txt" }},
		{"legacy device", func(r *request) { r.Name = "CONOUT$.txt" }},
		{"trimmed name", func(r *request) { r.Name = "report.bin." }},
		{"ADS", func(r *request) { r.Name = "report.bin:secret" }},
		{"invalid Windows name", func(r *request) { r.Name = "report?.bin" }},
		{"control name", func(r *request) { r.Name = "report\n.bin" }},
		{"sensitive path", func(r *request) { r.Name = ".ssh" }},
		{"sensitive alias", func(r *request) { r.Name = "SSH~1" }},
		{"unnormalized name", func(r *request) { r.Name = "e\u0301.txt" }},
		{"negative size", func(r *request) { r.Size = -1 }},
		{"oversize", func(r *request) { r.Size = maxFileSize + 1 }},
		{"short secret", func(r *request) { r.Secret = "weak" }},
		{"secret newline", func(r *request) { r.Secret += "\n" }},
		{"DNS relay", func(r *request) { r.Relay.Address = "relay.example.com:9009" }},
		{"IPv6 relay", func(r *request) { r.Relay.Address = "[::1]:9009" }},
		{"no port", func(r *request) { r.Relay.Address = "127.0.0.1" }},
		{"zero port", func(r *request) { r.Relay.Address = "127.0.0.1:0" }},
		{"invalid port", func(r *request) { r.Relay.Address = "127.0.0.1:65536" }},
		{"empty relay password", func(r *request) { r.Relay.Password = "" }},
		{"long relay password", func(r *request) { r.Relay.Password = strings.Repeat("p", 257) }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := validRequest(t)
			tc.change(&req)
			if _, err := readRequest(strings.NewReader(requestJSON(t, req))); err == nil {
				t.Fatal("accepted unsafe request")
			}
		})
	}
}

func TestReadRequestRequiresOneBoundedCompleteJSON(t *testing.T) {
	input := requestJSON(t, validRequest(t))
	for _, bad := range []string{input + input, input + strings.Repeat(" ", maxInputBytes),
		strings.Replace(input, `"size":3,`, "", 1), strings.TrimSuffix(input, "}") + `,"unknown":true}`} {
		if _, err := readRequest(strings.NewReader(bad)); err == nil {
			t.Fatal("accepted missing, unknown, trailing, or oversized input")
		}
	}
}

func TestReadRequestChecksActualFilesystem(t *testing.T) {
	req := validRequest(t)
	if err := os.WriteFile(filepath.Join(req.Path, "existing"), []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readRequest(strings.NewReader(requestJSON(t, req))); err == nil {
		t.Fatal("accepted non-empty receive directory")
	}
	req.Mode, req.Path = "send", filepath.Join(req.Path, "existing")
	if _, err := readRequest(strings.NewReader(requestJSON(t, req))); err == nil {
		t.Fatal("accepted snapshot with a different name and size")
	}
	req.Name, req.Size = "existing", 4
	if _, err := readRequest(strings.NewReader(requestJSON(t, req))); err != nil {
		t.Fatal("rejected valid snapshot:", err)
	}
}

func TestReadRequestAcceptsZeroAndMaximumSize(t *testing.T) {
	for _, size := range []int64{0, maxFileSize} {
		req := validRequest(t)
		req.Size = size
		if _, err := readRequest(strings.NewReader(requestJSON(t, req))); err != nil {
			t.Fatal(err)
		}
	}
}
