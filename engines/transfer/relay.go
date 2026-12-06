package main

import (
	"context"
	"errors"
	"net"
	"strconv"
	"strings"

	"github.com/schollz/croc/v11/src/tcp"
)

type relaySettings struct {
	Host     string
	Ports    []string
	Password string
}

func readRelaySettings(getenv func(string) string) (relaySettings, error) {
	settings := relaySettings{Host: getenv("FILE_RELAY_HOST"), Password: getenv("FILE_RELAY_PASSWORD")}
	if settings.Host == "" {
		settings.Host = "127.0.0.1"
	}
	ports := getenv("FILE_RELAY_PORTS")
	if ports == "" {
		ports = "9009,9010"
	}
	settings.Ports = strings.Split(ports, ",")
	ip := net.ParseIP(settings.Host)
	if !validPassword(settings.Password) || ip == nil || ip.To4() == nil ||
		settings.Host != ip.To4().String() || ip.IsMulticast() || settings.Host == "255.255.255.255" || len(settings.Ports) < 2 {
		return settings, errInvalidRequest
	}
	seen := make(map[string]bool)
	for _, port := range settings.Ports {
		value, err := strconv.ParseUint(port, 10, 16)
		if err != nil || value == 0 || strconv.FormatUint(value, 10) != port || seen[port] {
			return settings, errInvalidRequest
		}
		seen[port] = true
	}
	return settings, nil
}

func runRelay(ctx context.Context, settings relaySettings) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	listeners := make([]net.Listener, 0, len(settings.Ports))
	defer func() {
		for _, listener := range listeners {
			_ = listener.Close()
		}
	}()
	for _, port := range settings.Ports {
		listener, err := net.Listen("tcp4", net.JoinHostPort(settings.Host, port))
		if err != nil {
			return err
		}
		listeners = append(listeners, listener)
	}
	capabilities, err := tcp.NewRelayCapabilitySet(min(len(settings.Ports)-1, 8))
	if err != nil {
		return err
	}
	results := make(chan error, len(listeners))
	for _, listener := range listeners {
		go func() {
			results <- tcp.RunWithListener(listener, settings.Password,
				tcp.WithCtx(ctx), tcp.WithBanner(strings.Join(settings.Ports[1:], ",")),
				tcp.WithLogLevel("error"), tcp.WithFastAdmission(capabilities))
		}()
	}
	select {
	case <-ctx.Done():
		for range listeners {
			<-results
		}
		return ctx.Err()
	case err := <-results:
		if err != nil {
			return err
		}
		return errors.New("relay stopped")
	}
}
