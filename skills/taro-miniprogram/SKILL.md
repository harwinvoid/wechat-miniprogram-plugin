---
name: taro-miniprogram
description: >-
  Use when building, configuring, optimizing, or debugging Taro 3/4 (React or
  Vue 3) projects targeting WeChat Mini Program (Taro 小程序、weapp、Vite/Webpack5、
  CustomWrapper、分包优化).
---

# Taro WeChat Mini Program Development

Use this skill when `wx_detect_project` reports `taro-react` or `taro-vue` (or when `config/index.*` and `@tarojs/taro` are present).

## 1. Inspect Project & Build Target

1. Call `wx_detect_project` to inspect `package.json`, `src/app.config.*`, `project.config.json` (`miniprogramRoot`, `miniprogramRootExists`), `taroProjectConfig` path, `taroBaseLevel`/`taroBaseLevelSource`, framework (`taro-react` vs `taro-vue`), and Taro bundler (`webpack5` vs `vite`).
2. Read `config/index.*` directly to confirm the exact `outputRoot` (commonly `dist/` or `dist/weapp`), Taro major version (3 vs 4), and compiler plugin config.

## 2. Authoring Pages & Configs

- Use `wx_scaffold_item` to generate page boilerplate:
  - `kind: "taro-react-page"` creates `index.tsx` (or `index.jsx`), `index.config.ts` (or `.js`), and a stylesheet matching the project's detected CSS preprocessor.
  - `kind: "taro-vue-page"` creates `index.vue` (with inline `<style>`) and `index.config.ts` (or `.js`) — no separate `.scss` file is created.
  - Passing `subpackage` outputs the `subPackages` registration snippet for `src/app.config.*`.
- Keep page metadata (`navigationBarTitleText`, `enablePullDownRefresh`, `enableShareAppMessage`, `usingComponents`) inside static `*.config.ts` / `*.config.js` with `definePageConfig(...)`, and app metadata inside `src/app.config.*` with `defineAppConfig(...)`.
- Register every page path in `src/app.config.*` (`pages` or `subPackages`).

## 3. Taro Lifecycle & Cross-Platform Rules

- Use Taro hooks (`useLoad`, `useDidShow`, `useDidHide`, `useReady`, `usePullDownRefresh`, `useReachBottom`, `useShareAppMessage`) from `@tarojs/taro` instead of browser `window` events.
- Access route params via `useLoad((options) => ...)` or `Taro.getCurrentInstance().router?.params`.
- Avoid browser-only APIs (`document.getElementById`, `window.localStorage`, `history.pushState`); use `Taro.createSelectorQuery()`, `Taro.setStorageSync()`, and `Taro.navigateTo()`.
- Wrap native custom components cleanly via `usingComponents` in `*.config.ts` and handle event detail (`e.detail`).
- See [Taro WeChat Pitfalls](./references/taro-wechat-pitfalls.md) for React 18 / Vue 3, share-hook config flags, selector scope, dynamic sibling `cn` replacement, `pure-view`/`static-view` `.nn` template swaps, keep-alive `<ScrollView>` patterns, and compilation traps.

## 4. Performance, Nesting Depth & Review Readiness

- Keep cumulative WXML depth (JSX + UI-library slot wrappers) below `mini.baseLevel` (default `16`) to avoid Taro `<comp>` recursive custom-component instantiation, especially inside `.map()` lists. Run `wx_audit_project` to inspect `domNesting`, `PERF_DOM_DEEP_NESTING`, `PERF_LIST_ITEM_DEEP_NESTING`, and `PERF_REDUNDANT_WRAPPER`.
- Wrap high-frequency interactive or deep subtrees (countdowns, forms, tab indicators, async sections) in `<CustomWrapper>` with state **colocated inside** the wrapped component so `setData` diffs only that subtree and template depth resets.
- Build first (`npm run build:weapp`) and call `wx_analyze_bundle({ projectPath })` so it scans the project's resolved `miniprogramRoot` (e.g., `dist/` or `dist/weapp`). Only pass `targetDir` when overriding a non-standard `outputRoot` — never hardcode `targetDir: "dist"` in multi-target repos that also emit `dist/h5/`.
- Before WeChat submission, run `wx_audit_project` (or invoke the `miniprogram-reviewer` / `miniprogram-perf-doctor` agents) since Taro weapp builds face the exact same WeChat privacy, domain, and 2 MB per-package / 20 MB total limits.
- See [Taro Performance Guide](./references/taro-performance.md) for `CustomWrapper`, `baseLevel = 16` nesting optimization, `VirtualList`, CSS/WXSS size reduction, and Taro 4 Webpack 5 (`mini.webpackChain`) vs Vite (`vitePlugins`) optimization.
