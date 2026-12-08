package network

import (
	"encoding/binary"
	"testing"
)

func TestSetupStreamRecords(t *testing.T) {
	valid := make([]byte, 40)
	binary.LittleEndian.PutUint32(valid[4:8], 14)
	for index, character := range "::$DATA" {
		binary.LittleEndian.PutUint16(valid[24+index*2:], uint16(character))
	}
	if !defaultStreamRecord(valid) || !defaultStreamRecord(valid[:38]) {
		t.Fatal("default stream rejected")
	}
	tail := append([]byte(nil), valid...)
	tail[38], tail[39] = 255, 255
	if !defaultStreamRecord(tail) {
		t.Fatal("unused buffer tail interpreted as another stream")
	}
	cases := map[string][]byte{
		"empty": nil, "header-truncated": valid[:23], "name-truncated": valid[:37],
	}
	for name, change := range map[string]func([]byte){
		"second-record":       func(data []byte) { binary.LittleEndian.PutUint32(data, 40) },
		"next-inside-header":  func(data []byte) { binary.LittleEndian.PutUint32(data, 1) },
		"next-outside-buffer": func(data []byte) { binary.LittleEndian.PutUint32(data, 0xffffffff) },
		"odd-length":          func(data []byte) { binary.LittleEndian.PutUint32(data[4:], 13) },
		"long-name":           func(data []byte) { binary.LittleEndian.PutUint32(data[4:], 16) },
		"empty-name":          func(data []byte) { binary.LittleEndian.PutUint32(data[4:], 0) },
		"named-stream":        func(data []byte) { binary.LittleEndian.PutUint16(data[26:], 'x') },
		"lowercase-type":      func(data []byte) { binary.LittleEndian.PutUint16(data[30:], 'd') },
	} {
		data := append([]byte(nil), valid...)
		change(data)
		cases[name] = data
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if defaultStreamRecord(data) {
				t.Fatal("nondefault stream record accepted")
			}
		})
	}
}
