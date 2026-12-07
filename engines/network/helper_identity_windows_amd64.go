package network

import (
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

type helperTokenStatistics struct {
	tokenID            windows.LUID
	authenticationID   windows.LUID
	expirationTime     int64
	tokenType          uint32
	impersonationLevel uint32
	dynamicCharged     uint32
	dynamicAvailable   uint32
	groupCount         uint32
	privilegeCount     uint32
	modifiedID         windows.LUID
}

func helperProcessCreated(process windows.Handle) (uint64, error) {
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(process, &created, &exited, &kernel, &user); err != nil {
		return 0, err
	}
	value := uint64(created.HighDateTime)<<32 | uint64(created.LowDateTime)
	if value == 0 {
		return 0, errHelperIdentity
	}
	return value, nil
}

func helperProcessIdentity(process windows.Handle) (_ helperIdentity, err error) {
	var token windows.Token
	if err := windows.OpenProcessToken(process, windows.TOKEN_QUERY, &token); err != nil {
		return helperIdentity{}, err
	}
	defer func() { err = errors.Join(err, token.Close()) }()
	return helperTokenIdentity(token)
}

func helperLinkedIdentity() (_ helperIdentity, err error) {
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		return helperIdentity{}, err
	}
	defer func() { err = errors.Join(err, token.Close()) }()
	elevated, err := helperTokenElevated(token)
	if err != nil || !elevated {
		return helperIdentity{}, errors.Join(errHelperIdentity, err)
	}
	var linked windows.Token
	var length uint32
	if err := windows.GetTokenInformation(token, windows.TokenLinkedToken, (*byte)(unsafe.Pointer(&linked)), uint32(unsafe.Sizeof(linked)), &length); err != nil {
		return helperIdentity{}, err
	}
	if linked != 0 {
		defer func() { err = errors.Join(err, linked.Close()) }()
	}
	if length != uint32(unsafe.Sizeof(linked)) || linked == 0 {
		return helperIdentity{}, errHelperIdentity
	}
	return helperTokenIdentity(linked)
}

func helperProcessElevated(process windows.Handle) (_ bool, err error) {
	var token windows.Token
	if err := windows.OpenProcessToken(process, windows.TOKEN_QUERY, &token); err != nil {
		return false, err
	}
	defer func() { err = errors.Join(err, token.Close()) }()
	return helperTokenElevated(token)
}

func helperTokenElevated(token windows.Token) (bool, error) {
	var elevated, length uint32
	if err := windows.GetTokenInformation(token, windows.TokenElevation, (*byte)(unsafe.Pointer(&elevated)), uint32(unsafe.Sizeof(elevated)), &length); err != nil {
		return false, err
	}
	if length != uint32(unsafe.Sizeof(elevated)) {
		return false, errHelperIdentity
	}
	return elevated != 0, nil
}

func helperTokenIdentity(token windows.Token) (helperIdentity, error) {
	userData, err := helperTokenBuffer(token, windows.TokenUser)
	if err != nil {
		return helperIdentity{}, err
	}
	userSID, err := helperTokenUserSID(userData)
	if err != nil {
		return helperIdentity{}, err
	}
	var stats helperTokenStatistics
	var length uint32
	if err := windows.GetTokenInformation(token, windows.TokenStatistics, (*byte)(unsafe.Pointer(&stats)), uint32(unsafe.Sizeof(stats)), &length); err != nil {
		return helperIdentity{}, err
	}
	if length != uint32(unsafe.Sizeof(stats)) {
		return helperIdentity{}, errHelperIdentity
	}
	var session uint32
	length = 0
	if err := windows.GetTokenInformation(token, windows.TokenSessionId, (*byte)(unsafe.Pointer(&session)), uint32(unsafe.Sizeof(session)), &length); err != nil {
		return helperIdentity{}, err
	}
	if length != uint32(unsafe.Sizeof(session)) {
		return helperIdentity{}, errHelperIdentity
	}
	groupsData, err := helperTokenBuffer(token, windows.TokenGroups)
	if err != nil {
		return helperIdentity{}, err
	}
	logonSID, err := helperTokenLogonSID(groupsData)
	if err != nil {
		return helperIdentity{}, err
	}
	return helperIdentity{
		userSID: userSID, logonSID: logonSID, sessionID: session,
		authenticationID: uint64(uint32(stats.authenticationID.HighPart))<<32 | uint64(stats.authenticationID.LowPart),
	}, nil
}

func helperTokenBuffer(token windows.Token, class uint32) ([]byte, error) {
	var length uint32
	err := windows.GetTokenInformation(token, class, nil, 0, &length)
	if !errors.Is(err, windows.ERROR_INSUFFICIENT_BUFFER) || length == 0 {
		return nil, errors.Join(errHelperIdentity, err)
	}
	data := make([]byte, length)
	var returned uint32
	if err := windows.GetTokenInformation(token, class, &data[0], length, &returned); err != nil {
		return nil, err
	}
	if returned == 0 || returned > length {
		return nil, errHelperIdentity
	}
	return data[:returned], nil
}

func helperTokenUserSID(data []byte) (string, error) {
	if len(data) < int(unsafe.Sizeof(windows.Tokenuser{})) {
		return "", errHelperIdentity
	}
	user := (*windows.Tokenuser)(unsafe.Pointer(&data[0]))
	return helperTokenSID(data, user.User.Sid)
}

func helperTokenLogonSID(data []byte) (string, error) {
	const offset = unsafe.Offsetof(windows.Tokengroups{}.Groups)
	if len(data) < int(offset) {
		return "", errHelperIdentity
	}
	count := *(*uint32)(unsafe.Pointer(&data[0]))
	if count == 0 || uint64(offset)+uint64(count)*uint64(unsafe.Sizeof(windows.SIDAndAttributes{})) > uint64(len(data)) {
		return "", errHelperIdentity
	}
	groups := unsafe.Slice((*windows.SIDAndAttributes)(unsafe.Pointer(&data[offset])), int(count))
	logonSID := ""
	for _, group := range groups {
		sid, err := helperTokenSID(data, group.Sid)
		if err != nil {
			return "", err
		}
		if group.Attributes&windows.SE_GROUP_LOGON_ID == windows.SE_GROUP_LOGON_ID {
			if logonSID != "" {
				return "", errHelperIdentity
			}
			logonSID = sid
		}
	}
	if logonSID == "" {
		return "", errHelperIdentity
	}
	return logonSID, nil
}

func helperTokenSID(data []byte, sid *windows.SID) (string, error) {
	if sid == nil || len(data) < 8 {
		return "", errHelperIdentity
	}
	start, pointer := uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(sid))
	if pointer < start || pointer-start > uintptr(len(data)-8) {
		return "", errHelperIdentity
	}
	offset := int(pointer - start)
	if offset+8+4*int(data[offset+1]) > len(data) || !sid.IsValid() {
		return "", errHelperIdentity
	}
	value := sid.String()
	if value == "" {
		return "", errHelperIdentity
	}
	return value, nil
}
