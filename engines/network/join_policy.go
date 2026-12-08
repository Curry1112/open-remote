package network

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"
	"time"
)

type joinHelperArguments struct {
	role          string
	brokerPID     uint32
	suffix        string
	brokerCreated uint64
}

func parseJoinHelperArgs(args []string) (joinHelperArguments, error) {
	if len(args) == 1 && (args[0] == "join-v1" || args[0] == "locate-v1") {
		return joinHelperArguments{role: args[0]}, nil
	}
	if len(args) != 4 || args[0] != "serve-join-v1" {
		return joinHelperArguments{}, errJoinProtocol
	}
	identity, err := parseHelperArgs([]string{"hello-v1", args[1], args[2], args[3]})
	if err != nil {
		return joinHelperArguments{}, errJoinProtocol
	}
	return joinHelperArguments{role: args[0], brokerPID: identity.brokerPID, suffix: identity.suffix, brokerCreated: identity.brokerCreated}, nil
}

type joinBrokerFrame struct {
	Version  int     `json:"version"`
	Status   string  `json:"status"`
	Sequence uint64  `json:"sequence"`
	Address  *string `json:"address"`
	Error    *string `json:"error"`
}

func validJoinBrokerFrame(frame joinBrokerFrame) bool {
	if frame.Version != 1 || frame.Sequence == 0 || frame.Sequence > joinSafeIntegerMax {
		return false
	}
	switch frame.Status {
	case "ready":
		return frame.Address != nil && usableJoinIPv4(*frame.Address) && frame.Error == nil
	case "waiting", "stopped":
		return frame.Address == nil && frame.Error == nil
	case "failed":
		return frame.Address == nil && frame.Error != nil && joinAllowed(*frame.Error, []string{"cancelled", "denied", "timeout", "deployment-unavailable", "protocol", "core-exited", "address-lost", "cleanup-unconfirmed"})
	default:
		return false
	}
}

func usableJoinIPv4(value string) bool {
	address := net.ParseIP(value)
	return address != nil && address.To4() != nil && address.String() == value && !address.IsUnspecified() && !address.IsLoopback() && !address.IsMulticast() && !address.IsLinkLocalUnicast() && value != "255.255.255.255"
}

func writeJoinBrokerFrame(writer io.Writer, frame joinBrokerFrame) error {
	if !validJoinBrokerFrame(frame) {
		return errJoinProtocol
	}
	body, err := json.Marshal(frame)
	if err != nil {
		return errJoinProtocol
	}
	return writeJoinFrameBody(writer, body, joinStateBodyLimit)
}

func readJoinBrokerFrame(reader io.Reader, previous uint64) (joinBrokerFrame, error) {
	body, err := readJoinFrameBody(reader, joinStateBodyLimit)
	if err != nil {
		return joinBrokerFrame{}, err
	}
	fields, err := joinJSONObject(body, "version", "status", "sequence", "address", "error")
	if err != nil || !joinHasFields(fields, "version", "status", "sequence", "address", "error") {
		return joinBrokerFrame{}, errJoinProtocol
	}
	var frame joinBrokerFrame
	if json.Unmarshal(body, &frame) != nil || !validJoinBrokerFrame(frame) || frame.Sequence <= previous {
		return joinBrokerFrame{}, errJoinProtocol
	}
	return frame, nil
}

func joinCoreConfig(material joinControlFrame, instanceID string) ([]byte, error) {
	if material.action != joinControlJoin || !validJoinName(material.networkName) || !validJoinSecret(material.networkSecret) || !validBootstrapPeers(material.bootstrapPeers) || !validJoinInstanceID(instanceID) {
		return nil, errJoinProtocol
	}
	var config strings.Builder
	fmt.Fprintf(&config, "instance_id = %q\ninstance_name = \"OpenRemote\"\nhostname = \"OpenRemote\"\ndhcp = true\nlisteners = [\"tcp://0.0.0.0:0\", \"udp://0.0.0.0:0\"]\nroutes = []\nexit_nodes = []\nproxy_network = []\nport_forwards = []\nipv6_public_addr_provider = false\nipv6_public_addr_auto = false\n", instanceID)
	for _, peer := range material.bootstrapPeers {
		fmt.Fprintf(&config, "\n[[peer]]\nuri = %q\n", peer)
	}
	fmt.Fprintf(&config, "\n[network_identity]\nnetwork_name = %q\nnetwork_secret = %q\n", material.networkName, material.networkSecret)
	config.WriteString("\n[flags]\nprivate_mode = true\nenable_ipv6 = false\naccept_dns = false\ndisable_upnp = true\nenable_exit_node = false\nproxy_forward_by_system = false\nno_tun = false\nuse_smoltcp = false\nenable_encryption = true\nenable_udp_broadcast_relay = false\nenable_kcp_proxy = false\nenable_quic_proxy = false\n")
	return []byte(config.String()), nil
}

func validJoinInstanceID(value string) bool {
	if len(value) != 36 {
		return false
	}
	for index, digit := range value {
		if index == 8 || index == 13 || index == 18 || index == 23 {
			if digit != '-' {
				return false
			}
		} else if !(digit >= '0' && digit <= '9' || digit >= 'a' && digit <= 'f') {
			return false
		}
	}
	return true
}

func joinCoreEnvironment(environment []string) []string {
	result := []string{}
	for _, entry := range environment {
		key, _, found := strings.Cut(entry, "=")
		if found && (strings.EqualFold(key, "SystemRoot") || strings.EqualFold(key, "WINDIR")) {
			result = append(result, entry)
		}
	}
	return result
}

func joinProjectionFresh(frame joinStateFrame, currentTick uint64) bool {
	return currentTick >= frame.tick && currentTick-frame.tick <= 3000
}

func joinProjectionOutcome(frame *joinStateFrame, currentTick uint64, address string, sampleErr error, published bool) (bool, string) {
	if frame == nil {
		return false, ""
	}
	if !joinProjectionFresh(*frame, currentTick) {
		return false, "address-lost"
	}
	if frame.status != joinStateReady {
		return false, ""
	}
	if sampleErr != nil || address == "" && published {
		return false, "address-lost"
	}
	if address == "" {
		return false, ""
	}
	return true, ""
}

func joinFrameDeadline(start time.Time) time.Time       { return start.Add(5 * time.Second) }
func joinFrameExpired(deadline, current time.Time) bool { return !current.Before(deadline) }
