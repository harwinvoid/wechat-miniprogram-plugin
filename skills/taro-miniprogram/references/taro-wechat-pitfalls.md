# Taro WeChat Mini Program Pitfalls

## 1. Template, React 18 & Vue 3 Differences
- **No arbitrary HTML elements**: Use `@tarojs/components` (`View`, `Text`, `Image`, `ScrollView`, `Button`, `Input`) rather than `div`/`span`/`img` unless the HTML plugin is explicitly configured.
- **Vue 3 vs React tags**: In Vue 3 SFC `<template>`, use lowercase tags (`<view>`, `<text>`, `<image>`) rather than React PascalCase (`<View>`, `<Text>`). Call `Taro.nextTick` after reactive updates before calling `Taro.createSelectorQuery()`.
- **React 18 limits in weapp**: Automatic batching and `useId` work in Taro 3.5+/4, but web-only React 18 features (`Suspense` SSR streaming, `createPortal` to arbitrary DOM nodes) are unsupported in Mini Programs.
- **Event payload**: Mini Program native events carry values on `e.detail.value` (e.g., `Input`, `Picker`, `Switch`), whereas React web uses `e.target.value`.
- **Dynamic children inside `<Text>`**: Keep `<Text>` children simple strings/numbers; nested `<View>` inside `<Text>` behaves inconsistently in WXML.

## 2. Routing, Lifecycle & Static Config Flags
- **10-level page stack limit**: WeChat Mini Program caps `Taro.navigateTo` at 10 pages. Switch to `Taro.redirectTo` or `Taro.switchTab` for deep flows and tab roots.
- **TabBar navigation**: Pages declared in `app.config.*` `tabBar.list` must be placed in the **main package** and opened via `Taro.switchTab`, never `Taro.navigateTo`.
- **`useDidShow` vs `useEffect`**: `useEffect(..., [])` runs once on mount; `useDidShow` runs every time the page re-enters the foreground.
- **Share hooks require static config**: Using `useShareAppMessage` or `useShareTimeline` requires `enableShareAppMessage: true` / `enableShareTimeline: true` in `*.config.ts` (`definePageConfig`); otherwise WeChat keeps the share menu disabled.
- **Compile-time `config` vs runtime `src`**: `defineAppConfig` and `definePageConfig` are statically analyzed at build time — never reference runtime variables or dynamic imports inside `*.config.ts`.

## 3. Styling, Selectors & Review Compliance
- **Unsupported CSS selectors**: Avoid complex descendant/sibling selectors (`*`, `~`, `:has()`) in WXSS; prefer flat BEM or CSS Modules class names.
- **`<CustomWrapper>` selector boundary**: `Taro.createSelectorQuery().select(...)` cannot pierce `<CustomWrapper>` unless scoped with `.in(wrapperCtx)` inside `useReady` + `Taro.nextTick`.
- **Fixed positioning & safe area**: Use `env(safe-area-inset-bottom)` for bottom bars and watch for native `Input` / `Textarea` z-index layering quirks.
- **WeChat review compliance**: Taro weapp outputs are subject to the exact same `requiredPrivateInfos`, Privacy Authorization (`wx.requirePrivacyAuthorize` / `agreePrivacyAuthorization`), and HTTPS/WSS rules as native Mini Programs — run `wx_audit_project` before release.
