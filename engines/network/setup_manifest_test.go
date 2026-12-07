package network

import (
	"encoding/json"
	"strings"
	"testing"
)

func setupInventoryFixture(t *testing.T) string {
	t.Helper()
	files := map[string]string{}
	for _, name := range []string{
		"easytier-core.exe", "easytier-cli.exe", "wintun.dll",
		"LICENSE.open-remote.txt", "LICENSE.easytier.txt", "LICENSE.wintun.txt",
		"THIRD_PARTY_LICENSES.txt", "SOURCE.txt", "easytier-windows.patch", "build.json",
	} {
		files[name] = strings.Repeat("a", 64)
	}
	data, err := json.Marshal(map[string]any{"files": files})
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestSetupInventory(t *testing.T) {
	valid := setupInventoryFixture(t)
	for _, data := range []string{valid, " \r\n" + valid + "\t", valid + strings.Repeat(" ", manifestLimit-len(valid))} {
		inventory, err := parseSetupInventory([]byte(data))
		if err != nil || len(inventory.Files) != 10 || inventory.Files["SOURCE.txt"] != strings.Repeat("a", 64) {
			t.Fatalf("valid setup inventory rejected: %v", err)
		}
	}
	cases := map[string]string{
		"empty": "", "null": "null", "array": "[]",
		"oversize":      valid + strings.Repeat(" ", manifestLimit-len(valid)+1),
		"trailing-json": valid + "{}", "trailing-junk": valid + "x",
		"missing-root": `{}`, "null-files": `{"files":null}`,
		"unknown-root":     strings.Replace(valid, `{`, `{"source":"elsewhere",`, 1),
		"duplicate-root":   strings.Replace(valid, `{`, `{"files":{},`, 1),
		"case-root":        strings.Replace(valid, `"files"`, `"Files"`, 1),
		"duplicate-file":   strings.Replace(valid, `"files":{`, `"files":{"SOURCE.txt":"`+strings.Repeat("b", 64)+`",`, 1),
		"unknown-file":     strings.Replace(valid, `"files":{`, `"files":{"unknown.txt":"`+strings.Repeat("b", 64)+`",`, 1),
		"missing-file":     strings.Replace(valid, `"easytier-cli.exe":"`+strings.Repeat("a", 64)+`",`, "", 1),
		"path-file":        strings.Replace(valid, `"SOURCE.txt"`, `"../SOURCE.txt"`, 1),
		"case-file":        strings.Replace(valid, `"SOURCE.txt"`, `"source.txt"`, 1),
		"unicode-file":     strings.Replace(valid, `"wintun.dll"`, `"w\u0131ntun.dll"`, 1),
		"short-digest":     strings.Replace(valid, strings.Repeat("a", 64), "abcd", 1),
		"uppercase-digest": strings.Replace(valid, strings.Repeat("a", 64), strings.Repeat("A", 64), 1),
		"nonhex-digest":    strings.Replace(valid, strings.Repeat("a", 64), strings.Repeat("g", 64), 1),
		"null-digest":      strings.Replace(valid, `"`+strings.Repeat("a", 64)+`"`, `null`, 1),
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := parseSetupInventory([]byte(data)); err == nil {
				t.Fatal("invalid setup inventory accepted")
			}
		})
	}
}
