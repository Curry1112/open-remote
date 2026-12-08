package network

import (
	"testing"

	"golang.org/x/sys/windows"
)

func TestDescriptorPolicy(t *testing.T) {
	const trustedInstaller = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
	cases := []struct {
		name, sddl                 string
		product, volumeRoot, valid bool
	}{
		{"product", "O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)", true, false, true},
		{"system-owner", "O:SYD:P(A;;FA;;;SY)", true, false, true},
		{"trusted-installer", "O:" + trustedInstaller + "D:P(A;;FA;;;" + trustedInstaller + ")", true, false, true},
		{"ancestor", "O:BAD:(A;;FA;;;BA)(A;;GRGX;;;BU)", false, false, true},
		{"deny", "O:BAD:P(D;;FW;;;BU)(A;;FA;;;BA)(A;;FR;;;BU)", true, false, true},
		{"inherit-only", "O:BAD:P(A;CIIO;FA;;;CO)(A;;FA;;;BA)", true, false, true},
		{"volume-create", "O:BAD:(A;;0x00000006;;;BU)(A;;FA;;;BA)", false, true, true},
		{"program-files-create", "O:BAD:(A;;0x00000006;;;BU)(A;;FA;;;BA)", false, false, false},
		{"product-unprotected", "O:BAD:(A;;FA;;;BA)", true, false, false},
		{"user-owner", "O:BUD:P(A;;FA;;;BA)(A;;FR;;;BU)", true, false, false},
		{"null-dacl", "O:BAD:NO_ACCESS_CONTROL", false, false, false},
		{"missing-dacl", "O:BA", false, false, false},
		{"users-write", "O:BAD:P(A;;FW;;;BU)", true, false, false},
		{"everyone-write", "O:BAD:P(A;;GW;;;WD)", true, false, false},
		{"authenticated-write", "O:BAD:P(A;;FA;;;AU)", true, false, false},
		{"delete", "O:BAD:P(A;;SD;;;BU)", true, false, false},
		{"delete-child", "O:BAD:P(A;;0x00000040;;;BU)", true, false, false},
		{"write-dac", "O:BAD:P(A;;WD;;;BU)", true, false, false},
		{"write-owner", "O:BAD:P(A;;WO;;;BU)", true, false, false},
		{"write-attributes", "O:BAD:P(A;;0x00000100;;;BU)", true, false, false},
		{"write-ea", "O:BAD:P(A;;0x00000010;;;BU)", true, false, false},
		{"deny-does-not-cancel-allow", "O:BAD:P(D;;FW;;;BU)(A;;FW;;;BU)", true, false, false},
		{"object-ace", "O:BAD:P(OA;;FR;00000000-0000-0000-0000-000000000001;;BU)", true, false, false},
		{"volume-delete-child", "O:BAD:(A;;0x00000040;;;BU)", false, true, false},
		{"volume-generic-write", "O:BAD:(A;;GW;;;BU)", false, true, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sd, err := windows.SecurityDescriptorFromString(tc.sddl)
			if err != nil {
				t.Fatalf("invalid test SDDL: %v", err)
			}
			if err := checkDescriptor(sd, tc.product, tc.volumeRoot); (err == nil) != tc.valid {
				t.Fatalf("descriptor accepted=%v, want=%v: %v", err == nil, tc.valid, err)
			}
		})
	}
	if err := checkDescriptor(nil, true, false); err == nil {
		t.Fatal("nil descriptor accepted")
	}
}
