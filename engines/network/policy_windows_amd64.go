package network

import (
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

const trustedInstallerSID = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"

func trustedSID(sid *windows.SID) bool {
	return sid != nil && (sid.IsWellKnown(windows.WinLocalSystemSid) || sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) || sid.String() == trustedInstallerSID)
}

func checkDescriptor(sd *windows.SECURITY_DESCRIPTOR, product, volumeRoot bool) error {
	invalid := errors.New("untrusted payload security descriptor")
	if sd == nil {
		return invalid
	}
	owner, _, err := sd.Owner()
	if err != nil || !trustedSID(owner) {
		return invalid
	}
	control, _, err := sd.Control()
	if err != nil || product && control&windows.SE_DACL_PROTECTED == 0 {
		return invalid
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return invalid
	}
	readOnly := uint32(windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE | windows.GENERIC_READ | windows.GENERIC_EXECUTE)
	if volumeRoot {
		// Standard volume roots may allow creating children, never replacing existing ones.
		readOnly |= windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA
	}
	for index := uint32(0); index < uint32(dacl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(dacl, index, &ace) != nil || ace == nil {
			return invalid
		}
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 {
			continue
		}
		switch ace.Header.AceType {
		case windows.ACCESS_DENIED_ACE_TYPE:
			continue
		case windows.ACCESS_ALLOWED_ACE_TYPE:
			if ace.Header.AceSize < uint16(unsafe.Sizeof(*ace)) {
				return invalid
			}
			sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
			if !trustedSID(sid) && uint32(ace.Mask)&^readOnly != 0 {
				return invalid
			}
		default:
			return invalid
		}
	}
	return nil
}
