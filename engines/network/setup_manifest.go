package network

import (
	"bytes"
	"encoding/json"
	"errors"
)

var setupNames = [...]string{
	"easytier-core.exe", "easytier-cli.exe", "wintun.dll", "network-helper.exe",
	"LICENSE.open-remote.txt", "LICENSE.easytier.txt", "LICENSE.wintun.txt",
	"THIRD_PARTY_LICENSES.txt", "SOURCE.txt", "easytier-windows.patch", "rust-tun-owned.patch", "build.json",
}

type setupInventory struct {
	Files map[string]string
}

func parseSetupInventory(data []byte) (setupInventory, error) {
	invalid := errors.New("invalid embedded setup inventory")
	if len(data) > manifestLimit {
		return setupInventory{}, invalid
	}
	fields, err := jsonObject(json.NewDecoder(bytes.NewReader(data)), []string{"files"})
	if err != nil {
		return setupInventory{}, invalid
	}
	files, err := jsonObject(json.NewDecoder(bytes.NewReader(fields["files"])), setupNames[:])
	if err != nil {
		return setupInventory{}, invalid
	}
	inventory := setupInventory{Files: make(map[string]string, len(setupNames))}
	for name, encoded := range files {
		var digest string
		if json.Unmarshal(encoded, &digest) != nil || len(digest) != 64 {
			return setupInventory{}, invalid
		}
		for _, digit := range digest {
			if !(digit >= '0' && digit <= '9' || digit >= 'a' && digit <= 'f') {
				return setupInventory{}, invalid
			}
		}
		inventory.Files[name] = digest
	}
	return inventory, nil
}
