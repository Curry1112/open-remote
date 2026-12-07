package network

import (
	"errors"
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

func effectiveAdministrator() (err error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	administrators, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return fmt.Errorf("identify setup administrator group: %w", err)
	}
	member, err := windows.Token(0).IsMember(administrators)
	if err != nil {
		return fmt.Errorf("check effective setup administrator membership: %w", err)
	}
	if !member {
		return errors.New("effective setup identity is not an administrator")
	}
	var token windows.Token
	err = windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &token)
	if errors.Is(err, windows.ERROR_NO_TOKEN) {
		err = windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token)
	}
	if err != nil {
		return fmt.Errorf("open effective setup token: %w", err)
	}
	defer func() { err = errors.Join(err, token.Close()) }()
	var elevated, length uint32
	if err := windows.GetTokenInformation(token, windows.TokenElevation, (*byte)(unsafe.Pointer(&elevated)), uint32(unsafe.Sizeof(elevated)), &length); err != nil {
		return fmt.Errorf("query effective setup elevation: %w", err)
	}
	if length != uint32(unsafe.Sizeof(elevated)) || elevated == 0 {
		return errors.New("effective setup token is not proven elevated")
	}
	return nil
}
