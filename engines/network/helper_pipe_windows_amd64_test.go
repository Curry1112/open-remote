package network

import (
	"errors"
	"os"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestHelperPipePolicy(t *testing.T) {
	t.Run("open-retry-errors", func(t *testing.T) {
		for _, test := range []struct {
			name string
			err  error
			want bool
		}{
			{name: "file-not-found", err: windows.ERROR_FILE_NOT_FOUND, want: true},
			{name: "pipe-busy", err: windows.ERROR_PIPE_BUSY, want: true},
			{name: "access-denied", err: windows.ERROR_ACCESS_DENIED, want: false},
		} {
			t.Run(test.name, func(t *testing.T) {
				if got := helperPipeOpenRetryable(test.err); got != test.want {
					t.Fatalf("helper pipe retry classification = %v, want %v", got, test.want)
				}
			})
		}
	})
	for _, logonSID := range []string{"S-1-5-5-100-200", "S-1-5-5-300-400"} {
		t.Run(logonSID, func(t *testing.T) {
			sd, err := windows.SecurityDescriptorFromString(helperPipeSDDL(logonSID))
			if err != nil {
				t.Fatalf("invalid helper SDDL: %v", err)
			}
			owner, _, err := sd.Owner()
			if err != nil || owner == nil || !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
				t.Fatalf("helper owner is not Administrators: %v", err)
			}
			control, _, err := sd.Control()
			if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
				t.Fatalf("helper DACL is not protected: %v", err)
			}
			dacl, _, err := sd.DACL()
			if err != nil || dacl == nil || dacl.AceCount != 4 {
				t.Fatalf("helper DACL must have exactly four ACEs: %v", err)
			}
			want := map[string]uint32{
				"S-1-5-18":     windows.GENERIC_ALL,
				"S-1-5-32-544": windows.GENERIC_ALL,
				"S-1-3-4":      windows.READ_CONTROL,
				logonSID:       0x12019b,
			}
			for index := uint32(0); index < uint32(dacl.AceCount); index++ {
				var ace *windows.ACCESS_ALLOWED_ACE
				if err := windows.GetAce(dacl, index, &ace); err != nil || ace == nil {
					t.Fatalf("read helper ACE: %v", err)
				}
				if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Header.AceFlags != 0 || ace.Header.AceSize < uint16(unsafe.Sizeof(*ace)) {
					t.Fatal("helper DACL contains an unexpected ACE")
				}
				sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart)).String()
				mask, ok := want[sid]
				if !ok || uint32(ace.Mask) != mask {
					t.Fatalf("unexpected helper ACE: SID=%s mask=%#x", sid, ace.Mask)
				}
				delete(want, sid)
			}
			if len(want) != 0 {
				t.Fatal("helper DACL is missing a required ACE")
			}
			sacl, _, err := sd.SACL()
			if err != nil || sacl == nil || sacl.AceCount != 1 {
				t.Fatalf("helper SACL must have exactly one label: %v", err)
			}
			var label *windows.ACCESS_ALLOWED_ACE
			if err := windows.GetAce(sacl, 0, &label); err != nil || label == nil {
				t.Fatalf("read helper label: %v", err)
			}
			if label.Header.AceType != 0x11 || label.Header.AceFlags != 0 || label.Header.AceSize < uint16(unsafe.Sizeof(*label)) || label.Mask != 1 {
				t.Fatal("helper label is not mandatory no-write-up")
			}
			if sid := (*windows.SID)(unsafe.Pointer(&label.SidStart)); !sid.IsWellKnown(windows.WinMediumLabelSid) {
				t.Fatal("helper label is not medium integrity")
			}
		})
	}
	if helperPipeAccess != 0x12019b || helperPipeAccess&(0x4|windows.WRITE_DAC|windows.WRITE_OWNER) != 0 {
		t.Fatal("helper access includes forbidden rights")
	}
	t.Run("overlapped-abi", func(t *testing.T) {
		var overlapped windows.Overlapped
		if unsafe.Sizeof(overlapped) != 32 || unsafe.Alignof(overlapped) != 8 || unsafe.Offsetof(overlapped.InternalHigh) != 8 || unsafe.Offsetof(overlapped.Offset) != 16 || unsafe.Offsetof(overlapped.OffsetHigh) != 20 || unsafe.Offsetof(overlapped.HEvent) != 24 {
			t.Fatal("unexpected Windows amd64 OVERLAPPED ABI")
		}
	})
	t.Run("shell-execute-abi", func(t *testing.T) {
		var info helperShellExecuteInfo
		if unsafe.Sizeof(info) != 112 || unsafe.Offsetof(info.show) != 48 || unsafe.Offsetof(info.process) != 104 {
			t.Fatal("unexpected Windows amd64 SHELLEXECUTEINFOW ABI")
		}
	})
	t.Run("wait-deadline", func(t *testing.T) {
		if _, err := helperWaitMilliseconds(time.Now().Add(-time.Second)); !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("expired wait did not preserve timeout: %v", err)
		}
		milliseconds, err := helperWaitMilliseconds(time.Now().Add(time.Second))
		if err != nil || milliseconds == 0 || milliseconds > 1000 {
			t.Fatalf("invalid bounded wait: %d, %v", milliseconds, err)
		}
	})
}
