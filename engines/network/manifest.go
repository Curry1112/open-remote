package network

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
)

const (
	manifestLimit      = 16 * 1024
	upstreamCommit     = "8428a89d2dabc94c97d370ec607c6ca142473626"
	patchSHA256        = "93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d"
	rustTunCommit      = "12378839e7985283df0e4fb536b7137230356db5"
	rustTunPatchSHA256 = "dcf50176220d55351967e340012fb096b91390b4d831214d904b7d0b06ac04f9"
	protocSHA256       = "d7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b"
	wintunSHA256       = "e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce"
)

var payloadNames = [...]string{"easytier-core.exe", "easytier-cli.exe", "wintun.dll", "build.json"}

type buildManifest struct {
	Files map[string]string
}

func jsonObject(decoder *json.Decoder, names []string) (map[string]json.RawMessage, error) {
	invalid := errors.New("invalid manifest object")
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return nil, invalid
	}
	fields := make(map[string]json.RawMessage, len(names))
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return nil, invalid
		}
		name, ok := token.(string)
		if !ok {
			return nil, invalid
		}
		allowed := false
		for _, expected := range names {
			allowed = allowed || name == expected
		}
		if _, duplicate := fields[name]; !allowed || duplicate {
			return nil, invalid
		}
		var value json.RawMessage
		if decoder.Decode(&value) != nil {
			return nil, invalid
		}
		fields[name] = value
	}
	if token, err = decoder.Token(); err != nil || token != json.Delim('}') || len(fields) != len(names) {
		return nil, invalid
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, invalid
	}
	return fields, nil
}

func parseManifest(data []byte) (buildManifest, error) {
	invalid := errors.New("invalid network build manifest")
	if len(data) > manifestLimit {
		return buildManifest{}, invalid
	}
	fields, err := jsonObject(json.NewDecoder(bytes.NewReader(data)), []string{"upstreamCommit", "patchSha256", "rustTunCommit", "rustTunPatchSha256", "protocSha256", "files"})
	if err != nil {
		return buildManifest{}, invalid
	}
	for name, expected := range map[string]string{"upstreamCommit": upstreamCommit, "patchSha256": patchSHA256, "rustTunCommit": rustTunCommit, "rustTunPatchSha256": rustTunPatchSHA256, "protocSha256": protocSHA256} {
		var value string
		if json.Unmarshal(fields[name], &value) != nil || value != expected {
			return buildManifest{}, invalid
		}
	}
	files, err := jsonObject(json.NewDecoder(bytes.NewReader(fields["files"])), payloadNames[:3])
	if err != nil {
		return buildManifest{}, invalid
	}
	manifest := buildManifest{Files: make(map[string]string, 3)}
	for name, encoded := range files {
		var digest string
		if json.Unmarshal(encoded, &digest) != nil || len(digest) != 64 {
			return buildManifest{}, invalid
		}
		for _, digit := range digest {
			if !(digit >= '0' && digit <= '9' || digit >= 'a' && digit <= 'f') {
				return buildManifest{}, invalid
			}
		}
		manifest.Files[name] = digest
	}
	if manifest.Files["wintun.dll"] != wintunSHA256 {
		return buildManifest{}, invalid
	}
	return manifest, nil
}
