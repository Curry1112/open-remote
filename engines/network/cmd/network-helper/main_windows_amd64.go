package main

import (
	"os"

	"open-remote/engines/network"
)

func main() {
	os.Exit(network.HelperMain(os.Args[1:], os.Stdout, os.Stderr))
}
