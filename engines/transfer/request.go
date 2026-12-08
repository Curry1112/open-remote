package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/schollz/croc/v11/src/receivefs"
)

var errInvalidRequest = errors.New("invalid request")
var secretPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{32,256}$`)

const (
	maxInputBytes = 16 * 1024
	maxFileSize   = int64(2 * 1024 * 1024 * 1024)
)

type relayConfig struct {
	Address  string `json:"address"`
	Password string `json:"password"`
}

type request struct {
	Mode   string      `json:"mode"`
	Path   string      `json:"path"`
	Name   string      `json:"name"`
	Size   int64       `json:"size"`
	Secret string      `json:"secret"`
	Relay  relayConfig `json:"relay"`
}

func readRequest(input io.Reader) (request, error) {
	req := request{Size: -1}
	data, err := io.ReadAll(io.LimitReader(input, maxInputBytes+1))
	if err != nil || len(data) > maxInputBytes {
		return req, errInvalidRequest
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF {
		return req, errInvalidRequest
	}
	name, nameErr := receivefs.Normalize(req.Name, false)
	stem, extension, hasExtension := strings.Cut(req.Name, ".")
	deviceName := strings.TrimRightFunc(stem, unicode.IsSpace)
	if hasExtension {
		deviceName += "." + extension
	}
	_, deviceErr := receivefs.Normalize(deviceName, false)
	if (req.Mode != "send" && req.Mode != "receive") || !filepath.IsAbs(req.Path) ||
		req.Name == "" || len(req.Name) > 255 || strings.ContainsAny(req.Name, `<>:"/\|?*`) ||
		nameErr != nil || name != req.Name || deviceErr != nil || req.Size < 0 || req.Size > maxFileSize ||
		!secretPattern.MatchString(req.Secret) || !validAddress(req.Relay.Address) || !validPassword(req.Relay.Password) {
		return req, errInvalidRequest
	}
	if err := rejectLinkedPath(req.Path); err != nil {
		return req, errInvalidRequest
	}
	info, err := os.Lstat(req.Path)
	if err != nil {
		return req, errInvalidRequest
	}
	if req.Mode == "send" {
		if !info.Mode().IsRegular() || info.Size() != req.Size || filepath.Base(req.Path) != req.Name {
			return req, errInvalidRequest
		}
	} else {
		entries, err := os.ReadDir(req.Path)
		if !info.IsDir() || err != nil || len(entries) != 0 {
			return req, errInvalidRequest
		}
	}
	return req, nil
}

func validAddress(address string) bool {
	host, port, err := net.SplitHostPort(address)
	ip := net.ParseIP(host)
	value, portErr := strconv.ParseUint(port, 10, 16)
	return err == nil && portErr == nil && value > 0 && ip != nil && ip.To4() != nil &&
		host == ip.To4().String() && !ip.IsUnspecified() && !ip.IsMulticast() && host != "255.255.255.255"
}

func validPassword(password string) bool {
	return password != "" && len(password) <= 256 && strings.TrimSpace(password) == password &&
		!strings.ContainsAny(password, "\x00\r\n")
}

func rejectLinkedPath(name string) error {
	for current := filepath.Clean(name); ; {
		info, err := os.Lstat(current)
		if err != nil || info.Mode()&os.ModeSymlink != 0 || isReparsePoint(info) {
			return errInvalidRequest
		}
		parent := filepath.Dir(current)
		if parent == current {
			return nil
		}
		current = parent
	}
}
