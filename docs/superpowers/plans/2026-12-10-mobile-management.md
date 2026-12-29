# Android/iOS Mobile Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Add runnable Android and iOS application source for the existing authentication, device sharing and session approval service, with an explicit handoff to separately installed Moonlight and an existing VPN route.

**Architecture:** An Expo development build uses React Native UI and a small pure TypeScript HTTP client exposed through `@open-remote/core/management`. It never imports the Node-based core entry point or desktop controller. Only the service origin and user token are persisted, together in platform secure storage; passwords are never persisted.

**Tech Stack:** The current stable Expo blank template's pinned React Native/React versions, Expo SecureStore and Clipboard, TypeScript, existing Node/tsx tests, and React Native component tests. Use npm workspaces and GitHub's standard hosted runners without paid build services.

## Scope and existing isolation

Work in the existing linked worktree `C:/Users/pc/.codex/worktrees/integrated-release/open-remote`, branch `feat/integrated-release`. Do not create another checkout or install/run native helpers on the user's streaming computer. Existing desktop and server behavior must continue to pass.

The user requested Android/iOS code and unattended continuation. The recorded first-stage design is the implementation boundary. Native video/audio/input and mobile VPN integration remain separate deliverables, and a management build must never be described as tested cross-province streaming.

## Files and responsibilities

- `packages/core/src/management.ts`: service origin validation, fixed API methods, DTO parsing, timeout and HTTP errors; no Node imports.
- `packages/core/test/management.test.ts`: fetch-boundary tests for origins, headers, routes, payloads and error statuses.
- `apps/server/test/mobile-management.test.ts`: run the shared client against the real server fixture to verify owner/guest authorization and address snapshots.
- `packages/core/package.json`: keep the existing export and add the `./management` subpath.
- `apps/mobile/package.json`, `app.json`, `index.ts`, `tsconfig.json`: pinned Expo application and local Android/iOS development commands.
- `apps/mobile/App.tsx`: login/register, devices/share/claim, session requests/decisions/end, manual refresh and copy approved session address.
- `apps/mobile/src/credentials.ts`: SecureStore adapter with one service-origin/token record and explicit clear; no plaintext fallback.
- `apps/mobile/test/`: credential and UI interaction tests, including missing data and authentication expiry.
- `apps/mobile/README.md`: build instructions and actual platform/network limits.
- Root package scripts, lockfile, TypeScript configuration and `.gitignore`: workspace integration, isolated native type environment and generated native files.
- `.github/workflows/mobile.yml`: mobile checks, Android debug APK and unsigned iOS simulator build, gated by actual command success.

## Task 1: Pure management API client

- [x] Write a test importing the new management subpath and verify it fails before implementation:

  ```ts
  const api = createManagementClient({serverUrl: 'https://remote.example', token: 'test-user-token', fetch: transport});
  assert.deepEqual(await api.devices(), [device]);
  assert.equal(observedUrl, 'https://remote.example/v1/devices');
  assert.equal(observedAuthorization, 'Bearer test-user-token');
  ```

  Run `npx tsx --test packages/core/test/management.test.ts`.

- [x] Implement this exact public contract (import `User`, `Device`, `Session` as types from `types.ts`):

  ```ts
  type AuthInput = {username: string; password: string};
  type AuthResult = {token: string; user: User};
  type ShareCode = {code: string; expiresAt: string};
  createManagementClient({serverUrl, token, fetch, allowLocalHttp});
  // Methods: login(AuthInput), register(AuthInput & {inviteCode: string}) -> AuthResult;
  // me() -> User; devices() -> Device[]; sessions() -> Session[];
  // share(deviceId) -> ShareCode; claim(code) -> Device;
  // request(deviceId), decide(sessionId, approve), end(sessionId) -> Session;
  // logout() -> void. All methods return Promises.
  ```

  Export `ManagementError` with a numeric `status` and `normalizeServiceUrl(value, allowLocalHttp = false)`. Use HTTPS origins only; allow HTTP only for explicit development loopback (`localhost`, `127.0.0.1`, `[::1]`, Android emulator `10.0.2.2`). Reject userinfo, path, query and fragment. Encode every path ID. Use only fixed `/v1` routes, JSON bodies, no-store, redirect rejection and a bounded timeout. Never put tokens in URLs. Reject malformed sensitive DTOs; render absent device address/online as unknown rather than fabricating values.

- [x] Add real-server integration with two users, one desktop-created/heartbeating device, share/claim, request, owner approval and ending. Assert the approved address equals the session snapshot. Assert an unrelated user cannot decide. The mobile client exposes no device creation or heartbeat method.
- [x] Run the new tests and existing core/server tests, then record results.

## Task 2: Mobile UI and secure credentials

- [ ] First write component/credential tests for login, restoration, sharing/claiming, request/approval/rejection/end, copying the approved snapshot, 401/403 removal and SecureStore failure. Confirm the new tests fail because the feature is missing.
- [ ] Implement a native screen with clear connection context and two tabs (devices and sessions), readable Chinese labels, native safe area/keyboard handling, accessible controls and disabled busy actions. Use a restrained ink/cream/green visual theme with native typography; avoid font or icon dependencies.
- [ ] Use the Task 1 contract directly. Accept server URL, username/password and registration code only where needed. Clear password after authentication. Securely restore only validated origin/token; restore must call `me()` before showing account data. A failed credential write must not produce a signed-in persisted state.
- [ ] Devices show name/platform/network, explicit online/offline/unknown and current address. Only an owner may share. Shared devices can request a session only when explicitly online. A claim input calls the real API and refreshes server data.
- [ ] Sessions display pending/approved/rejected/ended, requester, device and bound network/address. Only the device owner sees decision controls; requester/owner can end an active session. Copy is available only for an approved session with a valid bound address. Provide manual Moonlight pairing instructions, never an unverified deep link.
- [ ] Clear credentials/account/device/session/share state on logout and 401/403; clear share codes on navigation. Keep current data on transient network errors, expose retry/manual refresh, and clear loading in all paths. Prevent stale asynchronous work from repopulating state after logout/account changes.
- [ ] Test the UI against injected API/storage/clipboard boundaries. No API body or token in snapshots/log output. Run targeted tests and native TypeScript checks.

## Task 3: Expo project and platform verification

- [x] Read `expo-template-blank` metadata and `expo/bundledNativeModules.json` to select supported versions. Keep desktop React dependencies unchanged; isolate native TypeScript declarations.
- [x] Add workspace scripts for `mobile`, `test:mobile`, `typecheck:mobile`, `run:mobile:android` and `run:mobile:ios`. Name local build-and-launch commands `run`; build-only commands are documented and used by CI. Native builds use `expo prebuild` and platform tools, without EAS or account registration. Ignore `.expo`, generated `android/ios`, build outputs and signing files.
- [x] Add tests to root verification, run Expo dependency validation and create Android/iOS JavaScript production bundles with Metro. The client imports only the pure management subpath; successful Metro resolution does not pull the Node-based core barrel into either platform.
- [ ] Add standard GitHub Actions Android debug APK and unsigned iOS simulator build jobs, with short artifact retention and read-only repository permission. Treat source/prebuild/bundling as distinct evidence from a native compile or device test.
- [x] Inspect local Android SDK/JDK availability before any local native compile. Never start a device VPN, helper, TUN or host service. Use hosted runners when the local toolchain is absent.

## Task 4: Integration review and delivery

- [ ] Review the diff against every design requirement and fix correctness/security gaps before claiming completion.
- [ ] Run `npm test`, `npm run typecheck`, `npm run typecheck:mobile`, `npm run build`, mobile tests and Expo checks. Run existing engine/desktop checks appropriate to dependency changes. Do not change or bypass the unrelated known Network core Windows setup test to turn checks green.
- [ ] Update mobile instructions and validation with exact results and limitations, commit/push to the existing development PR, and inspect the new mobile workflow checks. Link built artifacts only after successful native builds.
- [ ] Keep the full goal active if native compile or required real-device verification remains unproven. Do not equate a bundle export, placeholder page or green API tests with working Android/iOS streaming.
