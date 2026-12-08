package network

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

var setupFixtureNames = [...]string{
	"easytier-core.exe", "easytier-cli.exe", "wintun.dll", "network-helper.exe",
	"LICENSE.open-remote.txt", "LICENSE.easytier.txt", "LICENSE.wintun.txt",
	"THIRD_PARTY_LICENSES.txt", "SOURCE.txt", "easytier-windows.patch", "rust-tun-owned.patch", "build.json",
}

func setupInventoryFixture(t *testing.T, names []string) string {
	t.Helper()
	files := map[string]string{}
	for _, name := range names {
		files[name] = strings.Repeat("a", 64)
	}
	data, err := json.Marshal(map[string]any{"files": files})
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestSetupInventory(t *testing.T) {
	if !slices.Equal(setupNames[:], setupFixtureNames[:]) {
		t.Error("setup file order must contain exactly twelve files with helper fourth and build manifest last")
	}
	valid := setupInventoryFixture(t, setupFixtureNames[:])
	for _, data := range []string{valid, " \r\n" + valid + "\t", valid + strings.Repeat(" ", manifestLimit-len(valid))} {
		inventory, err := parseSetupInventory([]byte(data))
		if err != nil || len(inventory.Files) != 12 || inventory.Files["SOURCE.txt"] != strings.Repeat("a", 64) || inventory.Files["network-helper.exe"] != strings.Repeat("a", 64) {
			t.Fatalf("valid setup inventory rejected: %v", err)
		}
	}
	cases := map[string]string{
		"empty": "", "null": "null", "array": "[]",
		"oversize":      valid + strings.Repeat(" ", manifestLimit-len(valid)+1),
		"trailing-json": valid + "{}", "trailing-junk": valid + "x",
		"missing-root": `{}`, "null-files": `{"files":null}`,
		"unknown-root":      strings.Replace(valid, `{`, `{"source":"elsewhere",`, 1),
		"duplicate-root":    strings.Replace(valid, `{`, `{"files":{},`, 1),
		"case-root":         strings.Replace(valid, `"files"`, `"Files"`, 1),
		"duplicate-file":    strings.Replace(valid, `"files":{`, `"files":{"SOURCE.txt":"`+strings.Repeat("b", 64)+`",`, 1),
		"unknown-file":      strings.Replace(valid, `"files":{`, `"files":{"unknown.txt":"`+strings.Repeat("b", 64)+`",`, 1),
		"missing-file":      strings.Replace(valid, `"easytier-cli.exe":"`+strings.Repeat("a", 64)+`",`, "", 1),
		"missing-helper":    strings.Replace(valid, `"network-helper.exe":"`+strings.Repeat("a", 64)+`",`, "", 1),
		"missing-tun-patch": strings.Replace(valid, `"rust-tun-owned.patch":"`+strings.Repeat("a", 64)+`",`, "", 1),
		"old-eleven-file-inventory": setupInventoryFixture(t, []string{
			"easytier-core.exe", "easytier-cli.exe", "wintun.dll", "network-helper.exe",
			"LICENSE.open-remote.txt", "LICENSE.easytier.txt", "LICENSE.wintun.txt",
			"THIRD_PARTY_LICENSES.txt", "SOURCE.txt", "easytier-windows.patch", "build.json",
		}),
		"old-ten-file-inventory": setupInventoryFixture(t, []string{
			"easytier-core.exe", "easytier-cli.exe", "wintun.dll",
			"LICENSE.open-remote.txt", "LICENSE.easytier.txt", "LICENSE.wintun.txt",
			"THIRD_PARTY_LICENSES.txt", "SOURCE.txt", "easytier-windows.patch", "build.json",
		}),
		"path-file":        strings.Replace(valid, `"SOURCE.txt"`, `"../SOURCE.txt"`, 1),
		"case-file":        strings.Replace(valid, `"SOURCE.txt"`, `"source.txt"`, 1),
		"unicode-file":     strings.Replace(valid, `"wintun.dll"`, `"w\u0131ntun.dll"`, 1),
		"helper-case":      strings.Replace(valid, `"network-helper.exe"`, `"Network-helper.exe"`, 1),
		"helper-unicode":   strings.Replace(valid, `"network-helper.exe"`, `"network-he\u0131per.exe"`, 1),
		"helper-digest":    strings.Replace(valid, `"network-helper.exe":"`+strings.Repeat("a", 64)+`"`, `"network-helper.exe":"`+strings.Repeat("b", 63)+`"`, 1),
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
