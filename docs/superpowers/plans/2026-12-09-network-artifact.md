# Network setup artifact implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a fixed, source-bound development network setup artifact only after the existing hosted Windows native and cleanup gates pass.

**Architecture:** A pure Node module stages and verifies the exact setup/public-record snapshot. Existing native smoke scripts bind their setup input to that snapshot. GitHub Actions uploads the fixed directory only after all native smoke and final digest verification succeed; desktop consumption remains a separate gate.

**Tech Stack:** Node.js 24, standard filesystem/crypto, PowerShell 7, GitHub Actions.

---

### Task 1: Pure snapshot and verifier

**Files:** Create `scripts/network-artifact.mjs`, `scripts/test-network-artifact.mjs`; modify `package.json`.

- [x] Add temporary-file tests for the exported API:

  ```js
  const manifestSha256 = await stageNetworkArtifact(root, {
    projectCommit, repository: 'Curry1112/open-remote', runId: '123', runAttempt: '1',
  });
  await verifyNetworkArtifact(join(root, 'local/network-artifact'), manifestSha256);
  ```

  Fixtures use inert bytes in `.exe`/`.dll` files. Assert exact snapshot bytes and refusal of a stale source commit, inventory changes, missing/extra/empty/linked files, manifest or payload corruption, and an already existing output directory.
- [x] Run `node --test scripts/test-network-artifact.mjs` against the unimplemented API and confirm the valid-snapshot test fails.
- [x] Implement the minimal fixed-file reader, stage and verifier. Read/hash/write the same bytes; do not copy verified paths later. Keep all output under the fixed `local/network-artifact` directory and never delete existing output. CLI has only `stage` and `verify`; stage validates GitHub metadata against `git rev-parse HEAD` and writes `manifest-sha256` to `GITHUB_OUTPUT`; verify requires that digest.
- [x] Add `scripts/test-network-artifact.mjs` to the existing Node test command; run focused tests and `npm test`.

### Task 2: Bind native inputs and publish only after acceptance

**Files:** Modify `.github/workflows/network-core.yml`, `scripts/smoke-network-helper.ps1`, `scripts/smoke-network-setup.ps1`.

- [x] Add the new script paths to push/PR filters; pin Node 24.14.1 and run the offline artifact tests before native work.
- [x] Stage immediately after `build-network-setup.ps1`. Pass the staged setup SHA through a step output and environment to both existing native scripts; compare it with their setup hash before execution. Keep their hosted-only guard, required PASS names, no-SKIP rules and deletion behavior; hold setup without write/delete sharing and hash the same handle before cleanup.
- [x] After all native smoke passes, run `node scripts/network-artifact.mjs verify` with the stage's manifest digest, then `actions/upload-artifact@v6` for `local/network-artifact/`, named `open-remote-network-windows-x64`, with missing files treated as error and seven-day retention. Neither step uses `always()` or `continue-on-error`.
- [x] Parse the changed PowerShell and workflow; validate native-input digest matching using extracted pure checks and inert bytes. Do not run native scripts locally.

### Task 3: Document and review

**Files:** Modify `README.md`, `THIRD_PARTY_NOTICES.md`, `docs/deployment.md`, `docs/validation.md`.

- [x] Replace only current no-upload statements with the new producer boundary. State that a successful fresh hosted run is still required and desktop installation remains separate.
- [x] Run `npm test`, `npm run typecheck`, both existing pure PowerShell suites and `git diff --check`; have an independent agent review the diff against the design, then review code quality. Fix actionable findings and repeat affected checks. Node snapshot 16 PASS; digest/lock checks 12 PASS, notices 40 PASS, diagnostics 9 PASS; full application tests 220 PASS/1 existing Windows symlink SKIP. Spec review and separate quality review passed without native execution.
- [x] Commit and push the tested slice to the existing PR #2, update its description, and inspect the new workflow status without repeatedly retriggering billing-blocked jobs. Record actual results and pending native evidence; do not claim the complete one-install goal is achieved.
