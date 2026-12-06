package network

import (
	"strings"
	"testing"
)

func manifestFixture() string {
	return `{"upstreamCommit":"8428a89d2dabc94c97d370ec607c6ca142473626","patchSha256":"95ccdb796015966f29f092d1ae513b01fe83e6e36eb6206c19dcde5c688f00de","protocSha256":"d7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b","files":{"easytier-core.exe":"` + strings.Repeat("a", 64) + `","easytier-cli.exe":"` + strings.Repeat("b", 64) + `","wintun.dll":"e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce"}}`
}

func TestManifest(t *testing.T) {
	valid := manifestFixture()
	for _, data := range []string{valid, " \r\n" + valid + "\t", valid + strings.Repeat(" ", 16*1024-len(valid))} {
		manifest, err := parseManifest([]byte(data))
		if err != nil || len(manifest.Files) != 3 || manifest.Files["easytier-core.exe"] != strings.Repeat("a", 64) {
			t.Fatalf("valid manifest rejected: %v", err)
		}
	}
	cases := map[string]string{
		"empty": "", "null": "null", "array": "[]",
		"oversize":      valid + strings.Repeat(" ", 16*1024-len(valid)+1),
		"trailing-json": valid + "{}", "trailing-junk": valid + "x",
		"unknown-root":     strings.Replace(valid, `{"upstreamCommit"`, `{"unknown":1,"upstreamCommit"`, 1),
		"duplicate-root":   strings.Replace(valid, `{"upstreamCommit"`, `{"files":{},"upstreamCommit"`, 1),
		"duplicate-file":   strings.Replace(valid, `"files":{`, `"files":{"wintun.dll":"bad",`, 1),
		"case-root":        strings.Replace(valid, `"files"`, `"Files"`, 1),
		"missing-root":     strings.Replace(valid, `"patchSha256":"95ccdb796015966f29f092d1ae513b01fe83e6e36eb6206c19dcde5c688f00de",`, "", 1),
		"missing-file":     strings.Replace(valid, `"easytier-cli.exe":"`+strings.Repeat("b", 64)+`",`, "", 1),
		"extra-file":       strings.Replace(valid, `"files":{`, `"files":{"extra.dll":"`+strings.Repeat("c", 64)+`",`, 1),
		"path-file":        strings.Replace(valid, `"easytier-core.exe"`, `"../easytier-core.exe"`, 1),
		"wrong-upstream":   strings.Replace(valid, "8428a89d", "00000000", 1),
		"wrong-patch":      strings.Replace(valid, "95ccdb79", "00000000", 1),
		"wrong-protoc":     strings.Replace(valid, "d7a207fb", "00000000", 1),
		"wrong-wintun":     strings.Replace(valid, "e5da8447", "00000000", 1),
		"uppercase-digest": strings.Replace(valid, strings.Repeat("a", 64), strings.Repeat("A", 64), 1),
		"short-digest":     strings.Replace(valid, strings.Repeat("a", 64), "abcd", 1),
		"null-digest":      strings.Replace(valid, `"`+strings.Repeat("a", 64)+`"`, "null", 1),
		"null-files":       valid[:strings.Index(valid, `"files":`)] + `"files":null}`,
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := parseManifest([]byte(data)); err == nil {
				t.Fatal("invalid manifest accepted")
			}
		})
	}
}
