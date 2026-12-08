package main

import (
	"context"
	"errors"
	"net"
	"testing"
	"time"
)

func TestRelayRequiresExplicitAuthenticationAndIPv4Ports(t *testing.T) {
	for _, tc := range []struct {
		name   string
		values map[string]string
	}{
		{"missing password", nil},
		{"invalid password", map[string]string{"FILE_RELAY_PASSWORD": "bad\npassword"}},
		{"hostname", map[string]string{"FILE_RELAY_HOST": "relay.example.com"}},
		{"IPv6", map[string]string{"FILE_RELAY_HOST": "::1"}},
		{"multicast", map[string]string{"FILE_RELAY_HOST": "224.0.0.1"}},
		{"one port", map[string]string{"FILE_RELAY_PORTS": "9009"}},
		{"duplicate ports", map[string]string{"FILE_RELAY_PORTS": "9009,9009"}},
		{"zero port", map[string]string{"FILE_RELAY_PORTS": "9009,0"}},
		{"invalid port", map[string]string{"FILE_RELAY_PORTS": "9009,65536"}},
		{"empty port", map[string]string{"FILE_RELAY_PORTS": "9009,,9010"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := map[string]string{"FILE_RELAY_PASSWORD": "relay-auth"}
			if tc.values == nil {
				delete(values, "FILE_RELAY_PASSWORD")
			}
			for key, value := range tc.values {
				values[key] = value
			}
			if _, err := readRelaySettings(func(key string) string { return values[key] }); err == nil {
				t.Fatal("accepted invalid relay configuration")
			}
		})
	}
}

func TestRelayDefaultsToLoopbackAndAllowsExplicitPublicBind(t *testing.T) {
	values := map[string]string{"FILE_RELAY_PASSWORD": "relay-auth"}
	settings, err := readRelaySettings(func(key string) string { return values[key] })
	if err != nil || settings.Host != "127.0.0.1" || len(settings.Ports) != 2 ||
		settings.Ports[0] != "9009" || settings.Ports[1] != "9010" || settings.Password != values["FILE_RELAY_PASSWORD"] {
		t.Fatal("incorrect relay defaults")
	}
	values["FILE_RELAY_HOST"], values["FILE_RELAY_PORTS"] = "0.0.0.0", "10001,10002,10003"
	settings, err = readRelaySettings(func(key string) string { return values[key] })
	if err != nil || settings.Host != "0.0.0.0" || len(settings.Ports) != 3 {
		t.Fatal("rejected explicit public relay bind")
	}
}

func TestRelayCancellationClosesIdleConnectionsAndEveryListener(t *testing.T) {
	var ports []string
	var reserved []net.Listener
	for range 2 {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		reserved = append(reserved, listener)
		_, port, _ := net.SplitHostPort(listener.Addr().String())
		ports = append(ports, port)
	}
	for _, listener := range reserved {
		_ = listener.Close()
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- runRelay(ctx, relaySettings{Host: "127.0.0.1", Ports: ports, Password: "relay-auth"}) }()
	for _, port := range ports {
		deadline := time.Now().Add(2 * time.Second)
		for {
			connection, err := net.DialTimeout("tcp4", net.JoinHostPort("127.0.0.1", port), 20*time.Millisecond)
			if err == nil {
				defer connection.Close()
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("relay listener did not start")
			}
			time.Sleep(time.Millisecond)
		}
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatal("relay cancellation was not reported")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("relay waited for idle handshakes after cancellation")
	}
	for _, port := range ports {
		listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", port))
		if err != nil {
			t.Fatal("relay left a listener open after cancellation")
		}
		_ = listener.Close()
	}
}
