package network

import (
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Fabricated API rows only: this test does not query or change the Windows network.
func TestJoinOwnedSnapshot(t *testing.T) {
	address := windows.MibUnicastIpAddressRow{InterfaceLuid: 42, DadState: windows.IpDadStatePreferred, ValidLifetime: 100, OnLinkPrefixLength: 24}
	(*windows.RawSockaddrInet4)(unsafe.Pointer(&address.Address)).Family = windows.AF_INET
	(*windows.RawSockaddrInet4)(unsafe.Pointer(&address.Address)).Addr = [4]byte{10, 126, 126, 2}
	route := windows.MibIpForwardRow2{InterfaceLuid: 42, ValidLifetime: 100}
	route.DestinationPrefix.Prefix.Family = windows.AF_INET
	route.DestinationPrefix.PrefixLength = 24
	(*windows.RawSockaddrInet4)(unsafe.Pointer(&route.DestinationPrefix.Prefix)).Addr = [4]byte{10, 126, 126, 0}
	route.NextHop.Family = windows.AF_INET
	if got, err := joinAddressFromRows(42, []windows.MibUnicastIpAddressRow{address}, []windows.MibIpForwardRow2{route}); err != nil || got != "10.126.126.2" {
		t.Fatalf("owned address and subnet route not recognized: %s %v", got, err)
	}
	for name, change := range map[string]func(*windows.MibUnicastIpAddressRow, *windows.MibIpForwardRow2){
		"other-address-luid": func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) { a.InterfaceLuid = 43 },
		"other-route-luid":   func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) { r.InterfaceLuid = 43 },
		"tentative-address": func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) {
			a.DadState = windows.IpDadStateTentative
		},
		"expired-address": func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) { a.ValidLifetime = 0 },
		"expired-route":   func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) { r.ValidLifetime = 0 },
		"other-prefix": func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) {
			(*windows.RawSockaddrInet4)(unsafe.Pointer(&r.DestinationPrefix.Prefix)).Addr[2] = 1
		},
		"forward-route": func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) {
			(*windows.RawSockaddrInet4)(unsafe.Pointer(&r.NextHop)).Addr[0] = 10
		},
		"loopback-address": func(a *windows.MibUnicastIpAddressRow, r *windows.MibIpForwardRow2) {
			(*windows.RawSockaddrInet4)(unsafe.Pointer(&a.Address)).Addr = [4]byte{127, 0, 0, 1}
		},
	} {
		t.Run(name, func(t *testing.T) {
			a, r := address, route
			change(&a, &r)
			if got, _ := joinAddressFromRows(42, []windows.MibUnicastIpAddressRow{a}, []windows.MibIpForwardRow2{r}); got != "" {
				t.Fatalf("unproven address became ready: %s", got)
			}
		})
	}
	second := address
	(*windows.RawSockaddrInet4)(unsafe.Pointer(&second.Address)).Addr[3] = 3
	if got, err := joinAddressFromRows(42, []windows.MibUnicastIpAddressRow{address, second}, []windows.MibIpForwardRow2{route}); err == nil || got != "" {
		t.Fatal("ambiguous IPv4 accepted")
	}
}
