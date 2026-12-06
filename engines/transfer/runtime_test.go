package main

import (
	"context"
	"errors"
	"io"
	"testing"
	"time"
)

func TestCommandExitCodes(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want int
	}{
		{"success", nil, 0},
		{"invalid input", errInvalidRequest, 2},
		{"transfer failed", errors.New("private upstream message"), 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if code := runCommand(context.Background(), func(context.Context) error { return tc.err }); code != tc.want {
				t.Fatalf("exit = %d, want %d", code, tc.want)
			}
		})
	}
}

func TestCancellationWinsOverLibrarySuccess(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	code := runCommand(ctx, func(context.Context) error {
		cancel()
		return nil
	})
	if code != 130 {
		t.Fatalf("cancelled success exit = %d", code)
	}
	ctx, stop := context.WithTimeout(context.Background(), time.Millisecond)
	defer stop()
	code = runCommand(ctx, func(ctx context.Context) error { <-ctx.Done(); return nil })
	if code != 124 {
		t.Fatalf("timeout success exit = %d", code)
	}
}

func TestCancelledInputDoesNotWaitForEOF(t *testing.T) {
	input, writer := io.Pipe()
	defer writer.Close()
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		_, err := readRequestContext(ctx, input)
		result <- err
	}()
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("input returned %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("cancelled input waited for EOF")
	}
}
