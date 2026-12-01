---
name: miniprogram-e2e-testing
description: >-
  Use when writing, diagnosing, or running end-to-end (E2E) tests for WeChat
  Mini Programs using miniprogram-automator and WeChat DevTools automation mode.
---

# WeChat Mini Program E2E Testing (`miniprogram-automator`)

Use this skill to verify real rendered Mini Program flows end-to-end inside WeChat DevTools rather than relying on unit mocks.

## 1. Probe Automation Readiness

Call `wx_automator_probe` with the project path (and optional `port`, default `9420`) to check:
- Whether WeChat DevTools CLI is installed
- Whether `miniprogram-automator` is installed in the project or globally
- Whether the automation port (`127.0.0.1:9420`) is already listening
- Optionally set `generateTemplate: true` to receive a ready-to-run E2E smoke test script

## 2. Choose Launch vs Connect Mode

- **`automator.launch({ cliPath, projectPath })`**: Spawns DevTools in automation mode automatically. Best for clean CI/local single-run verification.
- **`automator.connect({ wsEndpoint: 'ws://127.0.0.1:9420' })`**: Connects to an already running DevTools instance started via `cli auto --project <dir> --auto-port 9420`. Fastest for iterative E2E runs.

Ensure **Settings -> Security Settings -> Service Port** is enabled in WeChat DevTools before running either mode.

## 3. Author Repeatable E2E Flows

1. Drive real user navigation (`reLaunch`, `navigateTo`, `switchTab`) and verify `page.path`.
2. Query real WXML elements via `await page.$('.selector')` and `await page.$$('.item')`, trigger `await el.tap()` or `await input.input(...)`, and assert rendered text (`await el.text()`) and page `data()`.
3. Stub external network/payment boundaries via `miniProgram.mockWxMethod(...)` only when real backend calls cannot run deterministically.
4. Capture evidence with `await miniProgram.screenshot({ path })` and always call `await miniProgram.close()` in `finally`.
5. Produce a repeatable E2E report summarizing commands run, assertions passed, and screenshot paths.

See [Automator Patterns & Recipes](./references/automator-patterns.md) for concrete test code and troubleshooting.
