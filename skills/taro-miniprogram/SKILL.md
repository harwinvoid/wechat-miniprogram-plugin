---
name: taro-miniprogram
description: >-
  Use when building, configuring, optimizing, or debugging Taro 3/4 (React or
  Vue) projects targeting WeChat Mini Program (weapp).
---

# Taro WeChat Mini Program Development

Use this skill when `wx_detect_project` reports `taro-react` or `taro-vue` (or when `config/index.*` and `@tarojs/taro` are present).

## 1. Inspect Project & Build Target

1. Call `wx_detect_project` to inspect `package.json`, `config/index.*`, `src/app.config.*`, and `project.config.json` (`miniprogramRoot`, typically `dist/`).
2. Confirm whether the project uses React or Vue 3 and Taro 3 or Taro 4.

## 2. Authoring Pages & Configs

- Use `wx_scaffold_item` with `kind: "taro-react-page"` or `"taro-vue-page"` to create `index.tsx`/`index.vue`, `index.config.ts`, and `index.scss`.
- Keep page metadata (`navigationBarTitleText`, `enablePullDownRefresh`, `usingComponents`) inside `*.config.ts` with `definePageConfig(...)`, and app metadata inside `src/app.config.ts` with `defineAppConfig(...)`.
- Register every page path in `src/app.config.ts` (`pages` or `subPackages`).

## 3. Taro Lifecycle & Cross-Platform Rules

- Use Taro hooks (`useLoad`, `useDidShow`, `useDidHide`, `useReady`, `usePullDownRefresh`, `useReachBottom`) from `@tarojs/taro` instead of browser `window` events.
- Access route params via `useLoad((options) => ...)` or `Taro.getCurrentInstance().router?.params`.
- Avoid browser-only APIs (`document.getElementById`, `window.localStorage`, `history.pushState`); use `Taro.createSelectorQuery()`, `Taro.setStorageSync()`, and `Taro.navigateTo()`.
- Wrap native custom components cleanly via `usingComponents` in `*.config.ts` and handle event detail (`e.detail`).
- See [Taro WeChat Pitfalls](./references/taro-wechat-pitfalls.md) for common compilation and runtime traps.

## 4. Performance & Bundle Analysis

- Wrap high-frequency interactive subtrees (countdowns, forms, tab indicators, chat bubbles) in `<CustomWrapper>` so `setData` diffs only that subtree.
- Inspect the compiled output (`dist/`) with `wx_analyze_bundle` (`targetDir: "dist"`) rather than only measuring `src/`, because WeChat enforces the 2 MB / 20 MB limits on the compiled output.
- See [Taro Performance Guide](./references/taro-performance.md) for `CustomWrapper`, virtual lists, CSS/WXSS size reduction, and `mini.webpackChain` optimization.
