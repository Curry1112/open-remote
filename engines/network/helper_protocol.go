package network

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"unicode/utf8"
)

const helperBodyLimit = 256

type helperFrame uint8

const (
	helperHello helperFrame = iota + 1
	helperAuthenticated
	helperExit
)

type helperArguments struct {
	probe         bool
	brokerPID     uint32
	suffix        string
	brokerCreated uint64
}

type helperOutcome uint8

const (
	helperOutcomeAuthenticated helperOutcome = iota + 1
	helperOutcomeDenied
	helperOutcomeCancelled
	helperOutcomeTimeout
	helperOutcomeUnavailable
)

var errHelperProtocol = errors.New("invalid helper protocol")

// args excludes argv[0].
func parseHelperArgs(args []string) (helperArguments, error) {
	if len(args) == 1 && args[0] == "probe-v1" {
		return helperArguments{probe: true}, nil
	}
	if len(args) != 4 || args[0] != "hello-v1" || len(args[2]) != 32 {
		return helperArguments{}, errHelperProtocol
	}
	pid, err := strconv.ParseUint(args[1], 10, 32)
	if err != nil || pid == 0 || strconv.FormatUint(pid, 10) != args[1] {
		return helperArguments{}, errHelperProtocol
	}
	for _, digit := range args[2] {
		if !(digit >= '0' && digit <= '9' || digit >= 'a' && digit <= 'f') {
			return helperArguments{}, errHelperProtocol
		}
	}
	created, err := strconv.ParseUint(args[3], 10, 64)
	if err != nil || created == 0 || strconv.FormatUint(created, 10) != args[3] {
		return helperArguments{}, errHelperProtocol
	}
	return helperArguments{brokerPID: uint32(pid), suffix: args[2], brokerCreated: created}, nil
}

func parseHelperFrame(data []byte, expected helperFrame) error {
	if len(data) == 0 || len(data) > helperBodyLimit || !utf8.Valid(data) {
		return errHelperProtocol
	}
	field, value := "action", ""
	switch expected {
	case helperHello:
		value = "hello"
	case helperAuthenticated:
		field, value = "result", "authenticated"
	case helperExit:
		value = "exit"
	default:
		return errHelperProtocol
	}
	fields, err := jsonObject(json.NewDecoder(bytes.NewReader(data)), []string{"version", field})
	if err != nil {
		return errHelperProtocol
	}
	var version int
	var actual string
	if json.Unmarshal(fields["version"], &version) != nil || version != 1 ||
		json.Unmarshal(fields[field], &actual) != nil || actual != value {
		return errHelperProtocol
	}
	return nil
}

func readHelperFrame(reader io.Reader, expected helperFrame) error {
	var prefix [4]byte
	if _, err := io.ReadFull(reader, prefix[:]); err != nil {
		return err
	}
	length := binary.LittleEndian.Uint32(prefix[:])
	if length == 0 || length > helperBodyLimit {
		return errHelperProtocol
	}
	var body [helperBodyLimit]byte
	if _, err := io.ReadFull(reader, body[:length]); err != nil {
		return err
	}
	return parseHelperFrame(body[:length], expected)
}

func writeHelperFrame(writer io.Writer, frame helperFrame) error {
	var body string
	switch frame {
	case helperHello:
		body = `{"version":1,"action":"hello"}`
	case helperAuthenticated:
		body = `{"version":1,"result":"authenticated"}`
	case helperExit:
		body = `{"version":1,"action":"exit"}`
	default:
		return errHelperProtocol
	}
	data := make([]byte, 4+len(body))
	binary.LittleEndian.PutUint32(data, uint32(len(body)))
	copy(data[4:], body)
	written, err := writer.Write(data)
	if err != nil {
		return err
	}
	if written != len(data) {
		return io.ErrShortWrite
	}
	return nil
}

func encodeHelperOutcome(outcome helperOutcome) ([]byte, error) {
	var result string
	switch outcome {
	case helperOutcomeAuthenticated:
		result = "authenticated"
	case helperOutcomeDenied:
		result = "denied"
	case helperOutcomeCancelled:
		result = "cancelled"
	case helperOutcomeTimeout:
		result = "timeout"
	case helperOutcomeUnavailable:
		result = "deployment-unavailable"
	default:
		return nil, errHelperProtocol
	}
	return []byte(`{"version":1,"outcome":"` + result + `"}`), nil
}
