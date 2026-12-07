//go:build network_setup

package main

import (
	"fmt"
	"os"

	"open-remote/engines/network"
)

func main() {
	if len(os.Args) != 2 || os.Args[1] != "install" && os.Args[1] != "uninstall" {
		fmt.Fprintln(os.Stderr, "usage: network-setup install|uninstall")
		os.Exit(2)
	}
	var err error
	if os.Args[1] == "install" {
		err = network.Install()
	} else {
		err = network.Uninstall()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
