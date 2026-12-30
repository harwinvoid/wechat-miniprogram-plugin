---
trigger: model_decision
description: "Apply whenever creating, modifying, reviewing, or auditing WeChat Mini Program projects (微信小程序、WXML、WXSS、Taro weapp、CloudBase 云开发、Skyline、miniprogram-ci)."
---

# WeChat Mini Program Engineering Rules

Apply these guardrails whenever creating, modifying, reviewing, or auditing WeChat Mini Program projects (Native WXML/WXSS/TS, Taro, or CloudBase).

## 1. Architecture & Package Size Limits
- **Enforce WeChat package caps**: Keep **each individual package (the main package and every subpackage) <= 2 MB** and the combined total across all packages **<= 20 MB**.
- **Enable lazy component loading**: Set `"lazyCodeLoading": "requiredComponents"` in `app.json` (or `src/app.config.ts`) unless explicitly constrained.
- **Split non-core flows into subpackages**: Keep only entry/tabBar pages and shared runtime in the main package; move secondary flows into `subPackages` (with `preloadRule` where appropriate).
- **Keep large assets remote**: Store large images, videos, fonts, and datasets on CDN or CloudBase Storage rather than bundling them into the Mini Program package.

## 2. Rendering & `setData` Discipline
- **Batch and minimize `setData` payloads**: Never call `setData` inside loops (`for`, `while`, `.forEach`, `.map`) and never pass unmodified large arrays/objects.
- **Use path updates for targeted mutations**: Update nested fields via path syntax (e.g. `this.setData({ 'list[0].checked': true })`).
- **Protect scroll & timer handlers**: Never call unthrottled `setData` inside `onPageScroll` / `usePageScroll`; use WXS, Skyline worklets, or `IntersectionObserver` for scroll-driven UI. Clean up timers and event listeners in `onUnload` / `detached`.
- **Require stable `wx:key`**: Every `wx:for` in WXML must declare a non-empty, unique, stable `wx:key` (never omit it for dynamic lists).
- **Control DOM / WXML / JSX nesting depth**: Avoid redundant single-child `<view>`/`<View>` wrappers (especially inside `wx:for`/`.map()`/`v-for` loops where nodes and `setData` paths multiply by N), use `<block>` or Fragments (`<>`) for conditionals/loops, and keep total page nodes well under 1000 and depth well under 32.

## 3. Security & WeChat Review Compliance
- **Never expose secrets in client code or repo**: Never commit or embed `appSecret`, payment keys (`mch_key` / `apiV3Key`), CloudBase admin secrets, internal API tokens, or `miniprogram-ci` upload private keys (`private.<appid>.key`) in client files, `project.config.json`, or git. Exchange `wx.login` codes on a trusted backend or CloudBase function.
- **Enforce HTTPS/WSS**: All production `wx.request`, `Taro.request`, `wx.uploadFile`, `wx.downloadFile`, and `wx.connectSocket` endpoints must use `https://` or `wss://` with configured server domains.
- **Declare privacy scopes accurately**: Declare sensitive location/address APIs in `requiredPrivateInfos` (`getFuzzyLocation` and `getLocation` are mutually exclusive) with matching `permission` descriptions, enable `"__usePrivacyCheck__": true` for local testing, and integrate WeChat's Privacy Authorization flow (`wx.getPrivacySetting`, `wx.requirePrivacyAuthorize`, `wx.onNeedPrivacyAuthorization`, `wx.openPrivacyContract`, and `<button open-type="agreePrivacyAuthorization">`).
- **Avoid deprecated user APIs**: Do not use legacy `wx.getUserInfo` or `wx.getUserProfile` (which returns a blank gray avatar and `"微信用户"` since Nov 2022) as a login/profile gate; use `wx.login` + avatar/nickname components (`open-type="chooseAvatar"`, `type="nickname"`) and upload chosen avatar temp files for persistence.

## 4. Taro & CloudBase Guardrails
- **Taro**: Keep page/app metadata in static `*.config.ts` / `*.config.js`; isolate high-frequency state inside `<CustomWrapper>` (with state colocated inside the wrapped component); avoid browser-only DOM globals (`window`, `document.cookie`, `localStorage`). Keep cumulative WXML depth (including UI library slot wrappers) below `mini.baseLevel` (default `16`) to avoid `<comp>` recursive custom-component instantiation, and avoid keeping hidden heavy tab/popup subtrees mounted (conditionally render when visible or enable your UI library's lazy-render / destroy-on-hide option). For keep-alive `<ScrollView>` or stateful subtrees (e.g., list-to-detail), use permanent fixed sibling slots (avoid `insertBefore`/`removeChild` triggering parent `cn` `setData`), never hide with `display: none`, and toggle only `className`/`style` (never dynamic extra props like `aria-hidden={cond ? true : undefined}` that swap Taro's `pure-view`/`static-view` `.nn` template and reset `scrollTop`).
- **CloudBase & CloudRun**: Inside cloud functions, always derive caller identity via `cloud.getWXContext().OPENID` (never trust client-supplied `event.openid` or `event.userId`; note `cloud.DYNAMIC_CURRENT_ENV` is server-only and HTTP/timer triggers have empty `OPENID`). In CloudRun (`wx.cloud.callContainer`), trust only gateway-injected `x-wx-openid` headers. Configure collection security rules and database indexes for production queries.

## 5. Bundled Tooling Preference
- Prefer the bundled `wx-tools` MCP tools (`wx_detect_project`, `wx_analyze_bundle`, `wx_audit_project`, `wx_scaffold_item`, `wx_devtools_cli`, `wx_automator_probe`) when inspecting projects, auditing code/bundles, scaffolding files, or driving WeChat DevTools.
