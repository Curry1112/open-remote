package main

import (
	"context"
	"errors"
	"io"
	"time"
)

func runCommand(ctx context.Context, operation func(context.Context) error) int {
	result := make(chan error, 1)
	go func() { result <- operation(ctx) }()
	var err error
	select {
	case err = <-result:
	case <-ctx.Done():
		timer := time.NewTimer(5 * time.Second)
		defer timer.Stop()
		select {
		case <-result:
		case <-timer.C:
		}
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return 124
	}
	if ctx.Err() != nil {
		return 130
	}
	if errors.Is(err, errInvalidRequest) {
		return 2
	}
	if err != nil {
		return 1
	}
	return 0
}

func readRequestContext(ctx context.Context, input io.ReadCloser) (request, error) {
	type result struct {
		req request
		err error
	}
	completed := make(chan result, 1)
	go func() {
		req, err := readRequest(input)
		completed <- result{req, err}
	}()
	select {
	case <-ctx.Done():
		_ = input.Close()
		return request{}, ctx.Err()
	case value := <-completed:
		return value.req, value.err
	}
}
