# SQLite Safety Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Reject incompatible management databases before application writes and verify recovery from a stopped-service directory backup.

**Architecture:** Move the unchanged schema into one internal `openDatabase(path)` helper. Use SQLite `user_version`, exact user-object definitions, an existing-file read-only preflight and writable recheck; exercise restoration through actual service APIs and filesystem copies.

**Tech Stack:** TypeScript, Node 24 `node:sqlite`, `node:test`, Fastify injection; no new dependencies.

## Task 1: Startup contract (root)

Files: create `apps/server/test/database.test.ts` and `apps/server/test/fixtures/legacy-schema.sql`; modify `apps/server/src/index.ts`; create `apps/server/src/database.ts`.

- [x] Save the original schema SQL as a historical fixture. Add real-file tests through `createApp` for new/legacy/current versions and byte-preserving rejection of incompatible versions and objects. Seed every persistent table in the legacy fixture test and compare rows/schema after adoption.
- [x] Run `node --import tsx --test apps/server/test/database.test.ts`; observe failures caused by missing version/rejection policy before changing production code.
- [x] Move only the existing schema literal into `database.ts`. Compare sorted `type`, `name`, `tbl_name`, `sql` rows excluding `sqlite_*`; use a short-lived memory database for the expected signature. Reject unsupported versions or shapes with a descriptive error.
- [x] For an existing path use `{ readOnly: true }` and close in `finally`, then reopen and recheck. Run accepted initialization/version writes transactionally. On any error close the writable connection. Replace inline initialization with `openDatabase(options.databasePath)`.
- [x] Rerun the targeted test; require zero failures. Check `ANALYZE` metadata, memory databases and current-version reopening.

## Task 2: Offline backup acceptance (backup agent)

File: create `apps/server/test/backup.test.ts` only. No production edits.

- [x] Use one guarded temporary root with source, backup and restored siblings, a fixed clock and an inert configured IPv4 file relay. Start no listener or native process.
- [x] Seed accounts, a logged-out token, device/heartbeat, consumed and unused shares, approved session and subsequently changed live device fields. Leave clipboard untaken and a file offered, with credentials already issued to its sender.
- [x] Capture complete API state, close the source, `cp` the entire source directory into backup and then restored directories. Open a separate service against the restored path.
- [x] Compare existing identities, lists, session snapshots and all account audit records before additional mutations; verify device heartbeat, password login, revoked token, sharing-code states and disappearance of ephemeral offers through their former IDs. Use `node --import tsx --test apps/server/test/backup.test.ts`.

## Task 3: Review and delivery (root + independent reviewers)

Files: `docs/architecture.md`, `docs/deployment.md`, `docs/roadmap.md`, `docs/validation.md`, these spec/plan documents and existing draft PR.

- [x] Run `npm test`, `npm run typecheck`, `npm run build:server` and `npm audit --omit=dev`; inspect all results.
- [x] Obtain separate spec-compliance and code-quality reviews; fix only substantiated issues and rerun relevant checks.
- [x] Document exact acceptance, offline recovery/refusal procedure and the difference from live deployment recovery. Keep real hardware/deployment and future migration/release requirements pending.
- [x] Commit and push the existing feature branch; update the existing draft PR. Wait for that commit's GitHub CI and inspect results; record verified evidence and artifact identity without rebuilding an unchanged local desktop installer.

Evidence: code commit `a567352` passed PR CI [47680087170](https://github.com/Curry1112/open-remote/actions/runs/47680087170), including 108/108 Linux tests, 15 Windows Electron checks, 5 Windows file checks, actual service/relay containers and NSIS upload. Details and artifact digest are in `docs/validation.md`.

The full UU-like product goal remains active after this bounded database milestone.
