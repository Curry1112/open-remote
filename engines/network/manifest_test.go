package network

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func manifestFixture() string {
	return `{"upstreamCommit":"8428a89d2dabc94c97d370ec607c6ca142473626","patchSha256":"93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d","rustTunCommit":"12378839e7985283df0e4fb536b7137230356db5","rustTunPatchSha256":"dcf50176220d55351967e340012fb096b91390b4d831214d904b7d0b06ac04f9","protocSha256":"d7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b","files":{"easytier-core.exe":"` + strings.Repeat("a", 64) + `","easytier-cli.exe":"` + strings.Repeat("b", 64) + `","wintun.dll":"e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce"}}`
}

func TestPatchBindings(t *testing.T) {
	_, source, _, ok := runtime.Caller(0)
	if !ok || !filepath.IsAbs(source) {
		t.Fatal("patch binding test requires an untrimmed source checkout")
	}
	packageDirectory := filepath.Dir(source)
	for name, directory := range map[string]string{
		"package-directory":    packageDirectory,
		"repository-directory": filepath.Join(packageDirectory, "..", ".."),
	} {
		t.Run(name, func(t *testing.T) {
			t.Chdir(directory)
			for _, patch := range []struct{ name, digest, pin string }{
				{"easytier-windows.patch", patchSHA256, "$patchSha256"},
				{"rust-tun-owned.patch", rustTunPatchSHA256, "$rustTunPatchSha256"},
			} {
				data, err := os.ReadFile(filepath.Join(packageDirectory, patch.name))
				if err != nil {
					t.Fatal(err)
				}
				if digest := fmt.Sprintf("%x", sha256.Sum256(data)); digest != patch.digest {
					t.Fatalf("actual %s SHA256 %s differs from Go manifest %s", patch.name, digest, patch.digest)
				}
				for _, name := range []string{"build-network-core.ps1", "build-network-setup.ps1"} {
					builder, err := os.ReadFile(filepath.Join(packageDirectory, "..", "..", "scripts", name))
					if err != nil {
						t.Fatal(err)
					}
					if strings.Count(string(builder), patch.pin+" = '"+patch.digest+"'") != 1 || strings.Count(string(builder), "$rustTunCommit = '"+rustTunCommit+"'") != 1 {
						t.Fatalf("%s must pin both reviewed patches and the fixed rust-tun commit", name)
					}
				}
			}
		})
	}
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
		"unknown-root":       strings.Replace(valid, `{"upstreamCommit"`, `{"unknown":1,"upstreamCommit"`, 1),
		"duplicate-root":     strings.Replace(valid, `{"upstreamCommit"`, `{"files":{},"upstreamCommit"`, 1),
		"duplicate-file":     strings.Replace(valid, `"files":{`, `"files":{"wintun.dll":"bad",`, 1),
		"case-root":          strings.Replace(valid, `"files"`, `"Files"`, 1),
		"missing-root":       strings.Replace(valid, `"patchSha256":"93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d",`, "", 1),
		"missing-file":       strings.Replace(valid, `"easytier-cli.exe":"`+strings.Repeat("b", 64)+`",`, "", 1),
		"extra-file":         strings.Replace(valid, `"files":{`, `"files":{"extra.dll":"`+strings.Repeat("c", 64)+`",`, 1),
		"path-file":          strings.Replace(valid, `"easytier-core.exe"`, `"../easytier-core.exe"`, 1),
		"wrong-upstream":     strings.Replace(valid, "8428a89d", "00000000", 1),
		"wrong-patch":        strings.Replace(valid, "93a5dcff", "00000000", 1),
		"old-patch":          strings.Replace(valid, "93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d", "95ccdb796015966f29f092d1ae513b01fe83e6e36eb6206c19dcde5c688f00de", 1),
		"wrong-tun-commit":   strings.Replace(valid, "12378839", "00000000", 1),
		"missing-tun-commit": strings.Replace(valid, `"rustTunCommit":"12378839e7985283df0e4fb536b7137230356db5",`, "", 1),
		"wrong-tun-patch":    strings.Replace(valid, "dcf50176", "00000000", 1),
		"missing-tun-patch":  strings.Replace(valid, `"rustTunPatchSha256":"dcf50176220d55351967e340012fb096b91390b4d831214d904b7d0b06ac04f9",`, "", 1),
		"wrong-protoc":       strings.Replace(valid, "d7a207fb", "00000000", 1),
		"wrong-wintun":       strings.Replace(valid, "e5da8447", "00000000", 1),
		"uppercase-digest":   strings.Replace(valid, strings.Repeat("a", 64), strings.Repeat("A", 64), 1),
		"short-digest":       strings.Replace(valid, strings.Repeat("a", 64), "abcd", 1),
		"null-digest":        strings.Replace(valid, `"`+strings.Repeat("a", 64)+`"`, "null", 1),
		"null-files":         valid[:strings.Index(valid, `"files":`)] + `"files":null}`,
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := parseManifest([]byte(data)); err == nil {
				t.Fatal("invalid manifest accepted")
			}
		})
	}
}
