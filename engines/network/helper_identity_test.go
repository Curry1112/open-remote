package network

import (
	"encoding/binary"
	"errors"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestHelperIdentity(t *testing.T) {
	base := helperIdentity{
		userSID: "S-1-5-21-100-200-300-1001", logonSID: "S-1-5-5-100-200",
		authenticationID: 0x64000000c8, sessionID: 1,
	}
	t.Run("direct-does-not-query-linked", func(t *testing.T) {
		queried := false
		err := matchHelperBroker(base, base, func() (helperIdentity, error) {
			queried = true
			return helperIdentity{}, errors.New("must not query")
		})
		if err != nil || queried || !sameHelperLogon(base, base) {
			t.Fatal("direct logon must pass without querying linked token")
		}
	})
	linkedHelper := base
	linkedHelper.authenticationID++
	linkedHelper.logonSID = "S-1-5-5-100-201"
	t.Run("exact-linked", func(t *testing.T) {
		queries := 0
		err := matchHelperBroker(linkedHelper, base, func() (helperIdentity, error) {
			queries++
			return base, nil
		})
		if err != nil || queries != 1 {
			t.Fatal("exact system-linked identity must match once")
		}
	})
	for name, mutate := range map[string]func(*helperIdentity){
		"user":           func(id *helperIdentity) { id.userSID += "1" },
		"logon":          func(id *helperIdentity) { id.logonSID += "1" },
		"authentication": func(id *helperIdentity) { id.authenticationID++ },
		"session":        func(id *helperIdentity) { id.sessionID++ },
	} {
		t.Run("different-"+name, func(t *testing.T) {
			other := base
			mutate(&other)
			if sameHelperLogon(base, other) {
				t.Fatal("different identity field ignored")
			}
			if err := matchHelperBroker(other, base, nil); err == nil || err.Error() != "invalid helper identity" {
				t.Fatal("unproven logon relation accepted or error leaked identity")
			}
		})
		t.Run("linked-different-"+name, func(t *testing.T) {
			other := base
			mutate(&other)
			err := matchHelperBroker(linkedHelper, base, func() (helperIdentity, error) { return other, nil })
			if err == nil || err.Error() != "invalid helper identity" {
				t.Fatal("inexact linked identity accepted or error leaked identity")
			}
		})
	}
	for _, name := range []string{"user", "session"} {
		t.Run("linked-cannot-cross-"+name, func(t *testing.T) {
			other := linkedHelper
			if name == "user" {
				other.userSID += "1"
			} else {
				other.sessionID++
			}
			queried := false
			err := matchHelperBroker(other, base, func() (helperIdentity, error) {
				queried = true
				return base, nil
			})
			if err == nil || queried {
				t.Fatal("linked relation cannot change helper user or Windows session")
			}
		})
	}
	t.Run("linked-error", func(t *testing.T) {
		err := matchHelperBroker(linkedHelper, base, func() (helperIdentity, error) {
			return base, errors.New("private-native-error")
		})
		if err == nil || err.Error() != "invalid helper identity" {
			t.Fatal("failed linked query accepted or raw error leaked")
		}
	})
	t.Run("statistics-abi", func(t *testing.T) {
		var stats helperTokenStatistics
		if unsafe.Sizeof(stats) != 56 || unsafe.Offsetof(stats.authenticationID) != 8 {
			t.Fatal("TOKEN_STATISTICS layout differs from Windows amd64 SDK")
		}
	})
	sidBytes := []byte{1, 1, 0, 0, 0, 0, 0, 5, 18, 0, 0, 0}
	t.Run("user-buffer", func(t *testing.T) {
		header := int(unsafe.Sizeof(windows.Tokenuser{}))
		data := make([]byte, header+len(sidBytes))
		copy(data[header:], sidBytes)
		user := (*windows.Tokenuser)(unsafe.Pointer(&data[0]))
		user.User.Sid = (*windows.SID)(unsafe.Pointer(&data[header]))
		got, err := helperTokenUserSID(data)
		if err != nil || got != "S-1-5-18" {
			t.Fatalf("valid bounded user SID rejected: %v", err)
		}
		for _, invalid := range [][]byte{nil, data[:header-1], data[:len(data)-1]} {
			if _, err := helperTokenUserSID(invalid); err == nil {
				t.Fatal("truncated user token buffer accepted")
			}
		}
		user.User.Sid = nil
		if _, err := helperTokenUserSID(data); err == nil {
			t.Fatal("nil user SID accepted")
		}
	})
	t.Run("sid-buffer-bounds", func(t *testing.T) {
		data := append(make([]byte, 8), sidBytes...)
		for _, item := range []struct {
			data []byte
			sid  *windows.SID
		}{
			{nil, nil},
			{data, nil},
			{data[8:], (*windows.SID)(unsafe.Pointer(&data[0]))},
			{data, (*windows.SID)(unsafe.Pointer(&data[len(data)-1]))},
			{data[:len(data)-1], (*windows.SID)(unsafe.Pointer(&data[8]))},
		} {
			if _, err := helperTokenSID(item.data, item.sid); err == nil {
				t.Fatal("SID outside actual returned buffer accepted")
			}
		}
		data[8] = 0
		if _, err := helperTokenSID(data, (*windows.SID)(unsafe.Pointer(&data[8]))); err == nil {
			t.Fatal("invalid SID revision accepted")
		}
	})
	groupBuffer := func(flags ...uint32) []byte {
		header := int(unsafe.Offsetof(windows.Tokengroups{}.Groups))
		size := int(unsafe.Sizeof(windows.SIDAndAttributes{}))
		data := make([]byte, header+len(flags)*(size+len(sidBytes)))
		binary.LittleEndian.PutUint32(data, uint32(len(flags)))
		for index, attributes := range flags {
			sidOffset := header + len(flags)*size + index*len(sidBytes)
			copy(data[sidOffset:], sidBytes)
			group := (*windows.SIDAndAttributes)(unsafe.Pointer(&data[header+index*size]))
			group.Sid = (*windows.SID)(unsafe.Pointer(&data[sidOffset]))
			group.Attributes = attributes
		}
		return data
	}
	t.Run("groups-buffer", func(t *testing.T) {
		data := groupBuffer(windows.SE_GROUP_ENABLED, windows.SE_GROUP_LOGON_ID|windows.SE_GROUP_ENABLED)
		got, err := helperTokenLogonSID(data)
		if err != nil || got != "S-1-5-18" {
			t.Fatalf("unique bounded logon SID rejected: %v", err)
		}
		header := int(unsafe.Offsetof(windows.Tokengroups{}.Groups))
		for _, invalid := range [][]byte{
			nil, data[:header-1], data[:header], data[:len(data)-1],
			groupBuffer(), groupBuffer(windows.SE_GROUP_ENABLED), groupBuffer(0x40000000),
			groupBuffer(windows.SE_GROUP_LOGON_ID, windows.SE_GROUP_LOGON_ID),
		} {
			if _, err := helperTokenLogonSID(invalid); err == nil {
				t.Fatal("missing, ambiguous or truncated token groups accepted")
			}
		}
		group := (*windows.SIDAndAttributes)(unsafe.Pointer(&data[header]))
		group.Sid = nil
		if _, err := helperTokenLogonSID(data); err == nil {
			t.Fatal("invalid non-logon group SID accepted")
		}
	})
}
