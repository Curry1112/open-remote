# Moonlight source delivery implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the exact pinned Moonlight source release archive and seven verified archive license texts with the bundled client.

**Architecture:** Move the current bounded source tar reader into a pure module, expand it to the seven fixed license members, and include the original source archive plus licenses in the existing verified media tree. Keep native launching and manifest schema unchanged.

**Tech Stack:** Node.js standard zlib/crypto, existing TypeScript runtime verifier, electron-builder.

---

### Task 1: Pure fixed-member source reader and build integration

**Files:** Create `scripts/media-source.mjs`, `scripts/test-media-source.mjs`; modify `scripts/build-media.mjs`.

- [x] Write offline tests for bounded regular tar-member reading, missing/duplicate/non-regular required members, invalid tar size, changed digest, and full fixed source archive SHA-256 refusal. Use deterministic inert tar fixtures; parameterize only the internal reader if required to test without downloading. Watch the intended valid-reader test fail before implementation.
- [x] Export the seven immutable reviewed member/output/size/SHA-256 records and the fixed source pins. Move rather than duplicate `sourceLicense` tar traversal from `build-media.mjs`; return verified original member bytes, retaining the bounded gunzip and per-entry extent checks.
- [x] In the build, write `sources/MoonlightSrc-6.2.0.tar.gz`, the existing root license and six additional license files, and expand `MEDIA_SOURCE.txt` with member/pin provenance and the incomplete external-dependency boundary. Add the seven new files to the same media manifest and retain the prepared-tree runtime verification.
- [x] Run `node --test scripts/test-media-source.mjs` without external executables/network; build the real cached source archive and verify seven text digests and included archive bytes.

### Task 2: Integration and verification

**Files:** Modify `package.json`, `README.md`, `THIRD_PARTY_NOTICES.md`, `docs/deployment.md`, `docs/validation.md` and the existing media design/plan statements that otherwise claim no source is delivered.

- [x] Add the offline test to `npm test`; update current delivery claims only, preserving historical P22 and the explicit unfinished external dependency/license closure.
- [x] Run full `npm test`, typecheck, real `npm run build` and `npm run package:win -- --publish never`. Inspect packaged media with `verifyBundledMoonlight` and compare all delivered files; verify ASAR main binds the new manifest digest. Record updated installer fingerprint separately from P22.
- [x] Independent spec and quality review; fix findings and repeat affected checks. Commit/push to existing PR #2 after root verifies. Never execute the installer or media/network applications locally; fresh installed lifecycle and two-endpoint gates remain pending.
