# UU Reference UI Refresh Implementation Plan

> **For agentic workers:** Use subagent-driven development for the independent mobile work and the parent for desktop implementation and integration. Track execution below.

**Goal:** Optimize the current desktop and mobile UI using the verified UU Remote layout and style references.

**Architecture:** Keep React/Electron and React Native views, their state, services and business logic. Change presentation and move the existing device enrollment/sharing panel above the device grid. Use separate renderer previews with demo service bridges for screenshots, without launching native streaming or networking.

**Tech Stack:** Existing React, CSS, React Native StyleSheet, Vite, Playwright and current tests. No new product packages.

---

## 1. Reference and scope

- [x] Inspect current source, test selectors and uncommitted state.
- [x] Open the official desktop and phone client screenshots; record sources and requirements in the design.
- [x] Choose cool gray/white, accessible blue actions, compact navigation and device-first content.

## 2. Desktop presentation

Files: `apps/desktop/renderer/src/App.tsx`, `apps/desktop/renderer/src/styles.css`.

- [x] Move the existing `utility-grid` enrollment/claim block ahead of the device section; preserve handlers and form IDs.
- [x] Adjust navigation branding, header labels and device illustration presentation only; preserve all existing action names and disabled conditions.
- [x] Replace the old forest-green CSS with one coherent light application theme. Retain selectors used by diagnostics, settings, pairing, clipboard, file transfer and responsive rules.
- [x] Build renderer with `node node_modules/vite/bin/vite.js build --config apps/desktop/vite.config.ts` and check TypeScript with `npm run typecheck`.

## 3. Mobile presentation (delegated)

File: `apps/mobile/App.tsx`; retain existing `test/App.test.tsx` behavior checks.

- [x] Compact the signed-in header, retain account/service information, and style device/session tabs and cards in the shared palette.
- [x] Give actions concise visible labels while retaining full accessibility labels, IDs and behavior.
- [x] Run `npm run test:mobile` and `npm run typecheck:mobile`; inspect signed-in and signed-out pages in the existing preview harness.

## 4. Verify and deliver

- [x] Run `node node_modules/tsx/dist/cli.mjs --test apps/desktop/test/*.test.ts` for the existing desktop behavior suite.
- [x] Use renderer-only Vite and ignored local demo fixtures to check navigation, settings, application-list UI and approval UI without real services.
- [x] Inspect screenshots at desktop 1366/1024 widths and phone 390/430 widths. Check document overflow and browser errors.
- [x] Review the diff for retained controls, no backend/service edits, and no embedded demo data.
- [x] Save selected previews to `D:/Chatcodex/artifacts/ui-uu-refresh/`, close preview resources and report validated scope and remaining native-device verification limits.

## Verification results

- Renderer production build and repository TypeScript check passed. Desktop behavior suite: 83 passed, 0 failed, 1 skipped because the source-symlink fixture requires Windows developer mode or extra privileges.
- Mobile tests: 38 passed, 0 failed; mobile TypeScript check passed. The new visible-label/accessibility-name check was verified failing before the label fix and passing afterward.
- Desktop preview: 13 layout checks at 1366/1024 widths, no horizontal overflow or page errors. Refresh, navigation, settings/application saves, application reads, pairing/cancel, approval and authentication UI were exercised through a local demo bridge.
- Mobile preview: login, devices and sessions at 390/430 widths, no horizontal overflow or runtime errors. All tested button accessibility names include their visible text. Final screenshots use the updated labels and text colors.
- Evidence and final images: `D:/Chatcodex/artifacts/ui-uu-refresh/desktop-preview-checks.json`, `mobile-preview-checks.json`, `desktop-devices-overview.png` and `mobile-overview.png`. Both overview images were visually inspected; preview browsers and services were closed.
- Only the desktop renderer, mobile presentation, mobile semantic test and this task's documents changed. Original untracked `.tmp-mobile-artifacts/` was preserved. No new installer was published.
- Native phone rendering and real streaming latency were not tested. Existing Apollo, Moonlight, EasyTier, pairing and network configuration were not changed.
