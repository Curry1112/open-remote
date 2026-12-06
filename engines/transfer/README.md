# File transfer helper

This program embeds `github.com/schollz/croc/v11` at `v11.6.9` (upstream commit
`923570223fa77a3780be354bba73c53c928d9347`). Build and test it with
`-tags croc_no_tailcat`; the tests reject builds that include the Tailcat runtime.

From the repository root, `node scripts/build-file-engine.mjs` produces
`apps/desktop/engines/open-remote-transfer.exe` on Windows and the matching
`THIRD_PARTY_LICENSES.txt`. The script enumerates compiled packages with the same
tags and environment as the build, includes module and package-directory license
notices plus croc's embedded-wordlist notices and the Go license, and fails if an
external compiled module has no license notice.

Run the transfer program without arguments and close stdin after writing one
JSON value, no larger than 16 KiB:

```json
{
  "mode": "send",
  "path": "D:\\private-snapshot\\report.bin",
  "name": "report.bin",
  "size": 3,
  "secret": "per-transfer-secret-provided-by-the-manager",
  "relay": {"address": "127.0.0.1:9009", "password": "private-relay-password"}
}
```

For `send`, `path` must be an ordinary file whose basename and size match the
request. For `receive`, it must be an existing empty staging directory. Paths and
their ancestors must contain no symbolic links or Windows reparse points. A name
must be a normalized, safe Windows basename. The accepted size is 0 through
2 GiB. The application generates the transfer secret and passes it via stdin.

The helper accepts an incoming manifest only when it contains exactly the
expected ordinary file with the expected size at the staging root. It rejects
archives marked for extraction, links, extra files, empty directories and all
overwrite questions. Both peers use the configured private IPv4 relay; the
receiver skips LAN discovery, and the sender disables its local relay.

The exit codes are 0 for library success, 1 for transfer failure, 2 for invalid
input, 124 for the one-hour transfer timeout and 130 for signal cancellation.
Cancellation takes precedence over a simultaneous successful library return.
The helper allows up to five seconds for shutdown before the process exits.
Stdout remains empty; stderr contains only a fixed failure message. The parent
also discards raw child output and independently verifies the resulting file's
name, type, size and SHA-256 before publishing it.

`open-remote-transfer relay` runs an explicit private relay using the same pinned
library. `FILE_RELAY_PASSWORD` is required, `FILE_RELAY_HOST` defaults to
`127.0.0.1`, and `FILE_RELAY_PORTS` defaults to `9009,9010`. Set an explicit IPv4
bind address (including `0.0.0.0` for deployment) and at least two unique ports.
All ports are bound before serving, and cancellation closes every listener and
connection. The management server does not launch this command automatically.

The receive prompt prevents unsafe writes after manifest decoding. Upstream
still decodes and allocates manifest data before calling that prompt, so a peer
that knows a valid transfer secret can consume substantial memory with a large
manifest. Process isolation and the timeout bound its lifetime, but this helper
does not impose an independent memory cap on that upstream parsing step.
