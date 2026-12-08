package network

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	joinControlBodyLimit = 4096
	joinStateBodyLimit   = 512
	joinSafeIntegerMax   = uint64(1<<53 - 1)
)

var errJoinProtocol = errors.New("invalid join protocol")

type joinControlAction string

const (
	joinControlJoin      joinControlAction = "join"
	joinControlLeave     joinControlAction = "leave"
	joinControlHeartbeat joinControlAction = "heartbeat"
)

type joinControlFrame struct {
	action         joinControlAction
	networkName    string
	networkSecret  string
	bootstrapPeers []string
	sequence       uint64
}

type joinStateStatus string

const (
	joinStateCreated joinStateStatus = "created"
	joinStateReady   joinStateStatus = "ready"
	joinStateRevoked joinStateStatus = "revoked"
)

type joinStateFrame struct {
	runID         string
	status        joinStateStatus
	nicGeneration uint64
	sequence      uint64
	tick          uint64
	luid          uint64
}

func parseJoinControlFrame(data []byte, previousHeartbeat uint64) (joinControlFrame, error) {
	if len(data) == 0 || len(data) > joinControlBodyLimit || !utf8.Valid(data) {
		return joinControlFrame{}, errJoinProtocol
	}
	fields, err := joinJSONObject(data, "version", "action", "networkName", "networkSecret", "bootstrapPeers", "sequence")
	if err != nil {
		return joinControlFrame{}, errJoinProtocol
	}
	version, ok := joinUint(fields["version"])
	if !ok || version != 1 {
		return joinControlFrame{}, errJoinProtocol
	}
	var action string
	if json.Unmarshal(fields["action"], &action) != nil {
		return joinControlFrame{}, errJoinProtocol
	}
	frame := joinControlFrame{action: joinControlAction(action)}
	switch frame.action {
	case joinControlJoin:
		if !joinHasFields(fields, "version", "action", "networkName", "networkSecret", "bootstrapPeers") ||
			json.Unmarshal(fields["networkName"], &frame.networkName) != nil ||
			json.Unmarshal(fields["networkSecret"], &frame.networkSecret) != nil ||
			json.Unmarshal(fields["bootstrapPeers"], &frame.bootstrapPeers) != nil ||
			!validJoinName(frame.networkName) || !validJoinSecret(frame.networkSecret) || !validBootstrapPeers(frame.bootstrapPeers) {
			return joinControlFrame{}, errJoinProtocol
		}
	case joinControlLeave:
		if !joinHasFields(fields, "version", "action") {
			return joinControlFrame{}, errJoinProtocol
		}
	case joinControlHeartbeat:
		if !joinHasFields(fields, "version", "action", "sequence") {
			return joinControlFrame{}, errJoinProtocol
		}
		frame.sequence, ok = joinUint(fields["sequence"])
		if !ok || frame.sequence == 0 || frame.sequence <= previousHeartbeat {
			return joinControlFrame{}, errJoinProtocol
		}
	default:
		return joinControlFrame{}, errJoinProtocol
	}
	return frame, nil
}

func parseJoinStateFrame(data []byte, previous *joinStateFrame) (joinStateFrame, error) {
	if len(data) == 0 || len(data) > joinStateBodyLimit || !utf8.Valid(data) {
		return joinStateFrame{}, errJoinProtocol
	}
	fields, err := joinJSONObject(data, "version", "runId", "status", "nicGeneration", "sequence", "tick", "luid")
	if err != nil || !joinHasFields(fields, "version", "runId", "status", "nicGeneration", "sequence", "tick", "luid") {
		return joinStateFrame{}, errJoinProtocol
	}
	version, ok := joinUint(fields["version"])
	if !ok || version != 1 {
		return joinStateFrame{}, errJoinProtocol
	}
	var frame joinStateFrame
	if json.Unmarshal(fields["runId"], &frame.runID) != nil || !validJoinRunID(frame.runID) ||
		json.Unmarshal(fields["status"], &frame.status) != nil ||
		(frame.status != joinStateCreated && frame.status != joinStateReady && frame.status != joinStateRevoked) {
		return joinStateFrame{}, errJoinProtocol
	}
	frame.nicGeneration, ok = joinUint(fields["nicGeneration"])
	if !ok || frame.nicGeneration == 0 {
		return joinStateFrame{}, errJoinProtocol
	}
	frame.sequence, ok = joinUint(fields["sequence"])
	if !ok || frame.sequence == 0 {
		return joinStateFrame{}, errJoinProtocol
	}
	frame.tick, ok = joinUint(fields["tick"])
	if !ok || frame.tick == 0 {
		return joinStateFrame{}, errJoinProtocol
	}
	if json.Unmarshal(fields["luid"], &frame.luid) != nil || frame.luid == 0 {
		return joinStateFrame{}, errJoinProtocol
	}
	if previous != nil && (frame.runID != previous.runID || frame.nicGeneration < previous.nicGeneration ||
		frame.sequence <= previous.sequence || frame.tick <= previous.tick ||
		frame.nicGeneration == previous.nicGeneration &&
			(frame.luid != previous.luid || previous.status == joinStateRevoked && frame.status != joinStateRevoked ||
				previous.status == joinStateReady && frame.status == joinStateCreated)) {
		return joinStateFrame{}, errJoinProtocol
	}
	return frame, nil
}

func readJoinControlFrame(reader io.Reader, previousHeartbeat uint64) (joinControlFrame, error) {
	body, err := readJoinFrameBody(reader, joinControlBodyLimit)
	if err != nil {
		return joinControlFrame{}, err
	}
	return parseJoinControlFrame(body, previousHeartbeat)
}

func readJoinStateFrame(reader io.Reader, previous *joinStateFrame) (joinStateFrame, error) {
	body, err := readJoinFrameBody(reader, joinStateBodyLimit)
	if err != nil {
		return joinStateFrame{}, err
	}
	return parseJoinStateFrame(body, previous)
}

func writeJoinControlFrame(writer io.Writer, frame joinControlFrame) error {
	var body []byte
	switch frame.action {
	case joinControlJoin:
		body, _ = json.Marshal(struct {
			Version        int      `json:"version"`
			Action         string   `json:"action"`
			NetworkName    string   `json:"networkName"`
			NetworkSecret  string   `json:"networkSecret"`
			BootstrapPeers []string `json:"bootstrapPeers"`
		}{1, string(frame.action), frame.networkName, frame.networkSecret, frame.bootstrapPeers})
	case joinControlLeave:
		body, _ = json.Marshal(struct {
			Version int    `json:"version"`
			Action  string `json:"action"`
		}{1, string(frame.action)})
	case joinControlHeartbeat:
		body, _ = json.Marshal(struct {
			Version  int    `json:"version"`
			Action   string `json:"action"`
			Sequence uint64 `json:"sequence"`
		}{1, string(frame.action), frame.sequence})
	default:
		return errJoinProtocol
	}
	if _, err := parseJoinControlFrame(body, 0); err != nil {
		return errJoinProtocol
	}
	return writeJoinFrameBody(writer, body, joinControlBodyLimit)
}

func writeJoinStateFrame(writer io.Writer, frame joinStateFrame) error {
	body, err := json.Marshal(struct {
		Version       int             `json:"version"`
		RunID         string          `json:"runId"`
		Status        joinStateStatus `json:"status"`
		NicGeneration uint64          `json:"nicGeneration"`
		Sequence      uint64          `json:"sequence"`
		Tick          uint64          `json:"tick"`
		LUID          uint64          `json:"luid"`
	}{1, frame.runID, frame.status, frame.nicGeneration, frame.sequence, frame.tick, frame.luid})
	if err != nil {
		return errJoinProtocol
	}
	if _, err := parseJoinStateFrame(body, nil); err != nil {
		return errJoinProtocol
	}
	return writeJoinFrameBody(writer, body, joinStateBodyLimit)
}

func readJoinFrameBody(reader io.Reader, limit int) ([]byte, error) {
	var prefix [4]byte
	if _, err := io.ReadFull(reader, prefix[:]); err != nil {
		return nil, err
	}
	length := binary.LittleEndian.Uint32(prefix[:])
	if length == 0 || length > uint32(limit) {
		return nil, errJoinProtocol
	}
	body := make([]byte, int(length))
	if _, err := io.ReadFull(reader, body); err != nil {
		return nil, err
	}
	return body, nil
}

func writeJoinFrameBody(writer io.Writer, body []byte, limit int) error {
	if len(body) == 0 || len(body) > limit {
		return errJoinProtocol
	}
	frame := make([]byte, 4+len(body))
	binary.LittleEndian.PutUint32(frame[:4], uint32(len(body)))
	copy(frame[4:], body)
	written, err := writer.Write(frame)
	if err != nil {
		return err
	}
	if written != len(frame) {
		return io.ErrShortWrite
	}
	return nil
}

func joinJSONObject(data []byte, allowed ...string) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return nil, errJoinProtocol
	}
	fields := make(map[string]json.RawMessage, len(allowed))
	for decoder.More() {
		token, err = decoder.Token()
		name, ok := token.(string)
		if err != nil || !ok || !joinAllowed(name, allowed) {
			return nil, errJoinProtocol
		}
		if _, duplicate := fields[name]; duplicate {
			return nil, errJoinProtocol
		}
		var value json.RawMessage
		if decoder.Decode(&value) != nil {
			return nil, errJoinProtocol
		}
		fields[name] = value
	}
	if token, err = decoder.Token(); err != nil || token != json.Delim('}') {
		return nil, errJoinProtocol
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errJoinProtocol
	}
	return fields, nil
}

func joinAllowed(name string, names []string) bool {
	for _, expected := range names {
		if name == expected {
			return true
		}
	}
	return false
}

func joinHasFields(fields map[string]json.RawMessage, names ...string) bool {
	if len(fields) != len(names) {
		return false
	}
	for _, name := range names {
		if _, ok := fields[name]; !ok {
			return false
		}
	}
	return true
}

func joinUint(value json.RawMessage) (uint64, bool) {
	var number uint64
	if len(value) == 0 || json.Unmarshal(value, &number) != nil || number > joinSafeIntegerMax {
		return 0, false
	}
	return number, true
}

func validJoinName(value string) bool {
	if len(value) == 0 || len(value) > 64 || strings.EqualFold(value, "default") {
		return false
	}
	for _, r := range value {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}

func validJoinSecret(value string) bool {
	if len(value) != 43 {
		return false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	return err == nil && len(decoded) == 32 && base64.RawURLEncoding.EncodeToString(decoded) == value
}

func validBootstrapPeers(peers []string) bool {
	if len(peers) < 1 || len(peers) > 2 {
		return false
	}
	for _, peer := range peers {
		if !validBootstrapPeer(peer) {
			return false
		}
	}
	return true
}

func validBootstrapPeer(value string) bool {
	if len(value) == 0 || len(value) > 512 || !utf8.ValidString(value) || strings.ContainsAny(value, "@?#\\") {
		return false
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return false
		}
	}
	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "tcp" && parsed.Scheme != "udp") || parsed.Opaque != "" || parsed.User != nil ||
		parsed.Host == "" || parsed.Path != "" || parsed.RawPath != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	host, port := parsed.Hostname(), parsed.Port()
	if host == "" || port == "" {
		return false
	}
	for _, digit := range port {
		if digit < '0' || digit > '9' {
			return false
		}
	}
	number, err := strconv.ParseUint(port, 10, 16)
	if err != nil || number == 0 {
		return false
	}
	if strings.Contains(host, ":") {
		return net.ParseIP(host) != nil && strings.HasPrefix(parsed.Host, "[")
	}
	return net.ParseIP(host) != nil || validBootstrapDNSName(host)
}

func validBootstrapDNSName(value string) bool {
	if len(value) == 0 || len(value) > 253 {
		return false
	}
	for _, label := range strings.Split(value, ".") {
		if len(label) == 0 || len(label) > 63 || !isASCIIAlphanumeric(label[0]) || !isASCIIAlphanumeric(label[len(label)-1]) {
			return false
		}
		for i := 0; i < len(label); i++ {
			character := label[i]
			if !isASCIIAlphanumeric(character) && character != '-' {
				return false
			}
		}
	}
	return true
}

func isASCIIAlphanumeric(value byte) bool {
	return value >= 'a' && value <= 'z' || value >= 'A' && value <= 'Z' || value >= '0' && value <= '9'
}

func validJoinRunID(value string) bool {
	if len(value) != 32 {
		return false
	}
	for _, digit := range value {
		if !(digit >= '0' && digit <= '9' || digit >= 'a' && digit <= 'f') {
			return false
		}
	}
	return true
}
