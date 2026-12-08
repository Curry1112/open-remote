package main

import (
	"os"

	"open-remote/engines/network"
)

func main() {
	os.Exit(network.JoinHelperMain(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
