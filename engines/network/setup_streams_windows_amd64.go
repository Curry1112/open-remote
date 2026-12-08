package network

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

func defaultStreamRecord(data []byte) bool {
	return len(data) >= 38 && binary.LittleEndian.Uint32(data[:4]) == 0 &&
		binary.LittleEndian.Uint32(data[4:8]) == 14 &&
		bytes.Equal(data[24:38], []byte{':', 0, ':', 0, '$', 0, 'D', 0, 'A', 0, 'T', 0, 'A', 0})
}

func withoutNamedStreams(file *os.File, directory bool) error {
	// One default stream fits in 40 bytes; larger results are unauthorized data.
	var aligned [5]uint64
	buffer := unsafe.Slice((*byte)(unsafe.Pointer(&aligned[0])), 40)
	err := windows.GetFileInformationByHandleEx(windows.Handle(file.Fd()), windows.FileStreamInfo, &buffer[0], uint32(len(buffer)))
	if directory && errors.Is(err, windows.ERROR_HANDLE_EOF) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("query setup object streams: %w", err)
	}
	if !defaultStreamRecord(buffer) {
		return errors.New("setup object contains unauthorized streams")
	}
	return nil
}
