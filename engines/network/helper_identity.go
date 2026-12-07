package network

import "errors"

type helperIdentity struct {
	userSID          string
	logonSID         string
	authenticationID uint64
	sessionID        uint32
}

var errHelperIdentity = errors.New("invalid helper identity")

func sameHelperLogon(a, b helperIdentity) bool {
	return a == b
}

func matchHelperBroker(helper, broker helperIdentity, linked func() (helperIdentity, error)) error {
	if sameHelperLogon(helper, broker) {
		return nil
	}
	if helper.userSID != broker.userSID || helper.sessionID != broker.sessionID || linked == nil {
		return errHelperIdentity
	}
	identity, err := linked()
	if err != nil || !sameHelperLogon(identity, broker) {
		return errHelperIdentity
	}
	return nil
}
