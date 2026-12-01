---
name: miniprogram-e2e-testing
description: >-
  Use when writing, diagnosing, or running end-to-end (E2E) tests for WeChat
  Mini Programs using miniprogram-automator and WeChat DevTools automation mode
  (小程序端到端测试、自动化测试、miniprogram-automator).
---

# WeChat Mini Program E2E Testing (`miniprogram-automator`)

Use this skill to verify real rendered Mini Program flows end-to-end inside WeChat DevTools rather than relying on unit mocks.

## 1. Probe Automation Readiness

Call `wx_automator_probe` with `projectPath` (and optional `port`, default `9420`) to check:
- Whether WeChat DevTools CLI is installed (`devtoolsCliPath`)
- Whether `miniprogram-automator` is installed locally (including monorepo/pnpm hoisted resolution) or globally
- Whether the automation port (`127.0.0.1` / `::1`) is already listening
- Optional template generation: pass `generateTemplate: true` to return a ready-to-run `.mjs` smoke script, or pass `outputPath` (relative path inside `projectPath`, e.g. `"e2e/smoke.mjs"`) to write it directly (`overwrite` defaults to `false`; pass `overwrite: true` only when replacing an existing script)

## 2. Choose Launch vs Connect Mode

- **`automator.launch({ cliPath, projectPath })`**: Spawns DevTools in automation mode automatically. Best for clean single-run verification; clean up with `await miniProgram.close()`.
- **`automator.connect({ wsEndpoint: 'ws://127.0.0.1:9420' })`**: Connects to an already running DevTools instance started via `wx_devtools_cli({ action: "auto", projectPath, autoPort: 9420 })`. Fastest for iterative E2E runs; clean up with **`miniProgram.disconnect()`** (synchronous) so you do **not** close the running DevTools window and kill the port!

Ensure **Settings -> Security Settings -> Service Port** is enabled in WeChat DevTools before running either mode.

## 3. Author Repeatable E2E Flows

1. Drive real user navigation (`reLaunch`, `navigateTo`, `switchTab`) and verify `page.path`.
2. Wait for real UI conditions (`await page.waitFor('.selector')` or `await page.waitFor(async () => ...)`), query WXML elements via `await page.$('.selector')` and `await page.$$('.item')`, trigger `await el.tap()` or `await input.input(...)`, and assert rendered text (`await el.text()`) and page `data()`.
3. Stub external network/payment boundaries via `miniProgram.mockWxMethod(...)` only when real backend calls cannot run deterministically — use a regular `function (options)` (not an arrow function), call `options.success?.(res)` / `options.complete?.(res)` for mocked routes, pass all other requests through via `this.origin(options)`, and restore with `await miniProgram.restoreWxMethod(...)`.
4. Capture evidence with `await miniProgram.screenshot({ path })` (using `os.tmpdir()` for cross-platform temp output) and close/disconnect properly in `finally` (`miniProgram.disconnect()` for `connect()`, `await miniProgram.close()` only for `launch()`).
5. Produce a repeatable E2E report summarizing commands run, assertions passed, and screenshot paths.

See [Automator Patterns & Recipes](./references/automator-patterns.md) for concrete cross-platform ESM test code, safe `mockWxMethod` patterns, and troubleshooting.
