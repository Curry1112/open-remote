# Integrated media packaging implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Windows Open Remote build self-contained for the control-side Moonlight client and expose a verified bundled-media boundary without changing existing external network or host configuration.

**Architecture:** The build downloads exact upstream release assets into ignored staging and verifies SHA-256. Electron packaging copies the verified client, original `sources/MoonlightSrc-6.2.0.tar.gz`, seven root/embedded-project license texts and `MEDIA_SOURCE.txt` into `resources/engines/media`, covered by the same manifest and embedded digest. The source record includes six fixed source Git commits and original-member/output mappings; source is not merged into Electron, and Qt/FFmpeg/SDL/OpenSSL external dependency source/build materials and full redistribution review remain separate gates. Main-process component discovery resolves only the verified bundled Moonlight executable first, while the existing user-selected executable remains an explicit fallback. No media or network process is started automatically; existing external mode remains unchanged.

**Tech Stack:** Node.js 24, TypeScript, Electron, electron-builder, GitHub release assets, SHA-256.

---

### Task 1: Add pinned media source manifest and build step

**Files:**
- Create: `scripts/media-manifest.mjs`
- Create: `scripts/build-media.mjs`
- Modify: `scripts/build.mjs`
- Reuse: `.gitignore` already ignores staging and generated engines
- Test: `scripts/test-media-build.mjs`

- [x] Define exact Moonlight x64 portable asset URL and SHA-256 from the reviewed v6.2.0 release, plus its corresponding-source archive. Keep staging under `local/` and reject unexpected file names, redirects outside approved HTTPS hosts, size overflow, and digest mismatches. Apollo remains outside this slice because its installer changes machine services and drivers.
- [x] Build a verified `apps/desktop/engines/media` directory containing only the approved assets and `MEDIA_SOURCE.txt`; the [source-delivery follow-up](2026-12-09-media-source-delivery.md) adds the unchanged official source archive and seven fixed license texts to the same manifest, with six source commit pins in the record. Do not run installers or executables.
- [x] Add a pure manifest test that rejects changed hashes and unexpected files without network access.
- [x] Call the media builder from `scripts/build.mjs` before desktop bundling and keep its output ignored.
- [x] Bind the generated manifest to the same desktop build with an injected SHA-256; runtime verification must not trust a replaceable manifest alone. Run that same verifier on the prepared tree before publishing it; omit empty ZIP directories that are not file parents.

### Task 2: Bundle and resolve verified Moonlight

**Files:**
- Modify: `apps/desktop/src/components.ts`
- Modify: `apps/desktop/src/main.ts`
- Modify: `packages/core/src/types.ts`
- Modify: `apps/desktop/test/components.test.ts`
- Modify: `scripts/smoke-installer.ts`
- Modify: `THIRD_PARTY_NOTICES.md`

- [x] Add a main-side fixed resource resolver that accepts only `resources/engines/media/Moonlight.exe` after manifest/hash verification; never accept renderer-provided paths for the bundled path.
- [x] Report bundled versus selected external source in diagnostics and keep old component IDs/API compatible.
- [x] Ensure the controller uses the bundled Moonlight path when present and only uses the selected path when the bundled resource is absent or invalid.
- [x] Run every bundled Moonlight list/pair/stream command with a dedicated writable profile under Electron user data, scoped by the management-service origin and Open Remote user ID. Place `portable.dat` there; retain profiles across logout/restart and never import external Moonlight credentials. Keep external commands unchanged.
- [x] Extend component tests for precedence, missing resource, digest mismatch, and arbitrary same-name executable rejection.
- [x] Extend installer smoke assertions for media resource, manifest, license/source record, and byte equality. Assertions are implemented; actual installed lifecycle execution remains a hosted-runner gate.

### Task 3: Document the release boundary and validate

**Files:**
- Modify: `README.md`
- Modify: `docs/architecture.md`
- Modify: `docs/modules.md`
- Modify: `docs/validation.md`
- Reuse: `.github/workflows/ci.yml` runs `npm test` and the complete build

- [x] State that the control-side Moonlight asset is now supplied by the build while Apollo host provisioning, EasyTier protected setup, drivers, signing, and two-device streaming remain explicit acceptance gates.
- [x] Include the pure media manifest test in `npm test`, which existing CI already runs, and ensure no runtime executable is launched during build.
- [x] Run focused tests, full TypeScript tests, typecheck, build and Windows package; record unavailable native gates without claiming them passed. P22 in `docs/validation.md` records 3 offline tests, 221 application tests (220 pass, 1 existing Windows symlink skip), exact packaged media equality, ASAR digest binding and the local installer fingerprint.

### Task 4: Follow-up gate for host/network integration

- [ ] Before changing the installer to silently install Apollo, Wintun, or EasyTier, verify supported portable/service install semantics, signed driver redistribution, exact setup upgrade/rollback protocol, and two disposable Windows endpoints.
- [ ] Add host/network setup IPC only after those contracts are tested; preserve external mode and existing user configuration throughout.
