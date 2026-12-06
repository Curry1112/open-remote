package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/schollz/croc/v11/src/logger"
)

func main() {
	output := os.Stderr
	devNull, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		fmt.Fprintln(output, "File transfer failed.")
		os.Exit(1)
	}
	os.Stdout, os.Stderr = devNull, devNull
	logger.SetOutput(io.Discard)
	log.SetOutput(io.Discard)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	var operation func(context.Context) error
	if len(os.Args) == 2 && os.Args[1] == "relay" {
		operation = func(ctx context.Context) error {
			settings, err := readRelaySettings(os.Getenv)
			if err != nil {
				return err
			}
			return runRelay(ctx, settings)
		}
	} else if len(os.Args) == 1 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Hour)
		defer cancel()
		operation = func(ctx context.Context) error {
			req, err := readRequestContext(ctx, os.Stdin)
			if err != nil {
				return err
			}
			return runTransfer(ctx, req)
		}
	} else {
		operation = func(context.Context) error { return errInvalidRequest }
	}
	code := runCommand(ctx, operation)
	if code != 0 {
		fmt.Fprintln(output, "File transfer failed.")
	}
	os.Exit(code)
}
