# WeChat Mini Program Engineering Rules

Apply these guardrails whenever creating, modifying, reviewing, or auditing WeChat Mini Program projects (Native WXML/WXSS/TS, Taro, or CloudBase).

## 1. Architecture & Package Size Limits
- **Enforce WeChat package caps**: Keep the main package **<= 2 MB** and the combined total across all packages **<= 20 MB**.
- **Enable lazy component loading**: Set `"lazyCodeLoading": "requiredComponents"` in `app.json` (or `src/app.config.ts`) unless explicitly constrained.
- **Split non-core flows into subpackages**: Keep only the entry/tabBar pages and shared runtime in the main package; move secondary modules into `subPackages` (with `preloadRule` where appropriate).
- **Keep large assets remote**: Store images, videos, fonts, and large JSON datasets on CDN or CloudBase Storage rather than bundling them into the local Mini Program package.

## 2. Rendering & `setData` Discipline
- **Batch and minimize `setData` payloads**: Never call `setData` inside loops (`for`, `while`, `.forEach`, `.map`) and never pass unmodified large arrays/objects.
- **Use path updates for targeted mutations**: Update nested fields via path syntax (e.g. `this.setData({ 'list[0].checked': true })`).
- **Protect scroll & timer handlers**: Never call unthrottled `setData` inside `onPageScroll`; use WXS or `IntersectionObserver` for scroll-driven UI. Clean up timers and event listeners in `onUnload` / `detached`.
- **Require stable `wx:key`**: Every `wx:for` in WXML must declare a unique, stable `wx:key` (never omit it for dynamic lists).

## 3. Security & WeChat Review Compliance
- **Never expose secrets in client code**: Never put `appSecret`, payment keys, CloudBase admin secrets, or internal API tokens in Mini Program client files or `project.config.json`. Exchange `wx.login` codes on a trusted backend or CloudBase cloud function.
- **Enforce HTTPS/WSS**: All production `wx.request`, `Taro.request`, `wx.uploadFile`, `wx.downloadFile`, and `wx.connectSocket` endpoints must use `https://` or `wss://` with configured ICP/request domains.
- **Declare privacy scopes accurately**: Declare sensitive location/address APIs in `requiredPrivateInfos` in `app.json` and integrate WeChat's Privacy Authorization flow (`wx.getPrivacySetting` / `wx.onNeedPrivacyAuthorization`) when collecting user data.
- **Avoid deprecated user APIs**: Do not use legacy `wx.getUserInfo` or `wx.getUserProfile` as a login gate; use `wx.login` + avatar/nickname fill-in components (`open-type="chooseAvatar"`, `type="nickname"`).

## 4. Taro & CloudBase Guardrails
- **Taro**: Keep page/app metadata in `*.config.ts`; isolate high-frequency state updates inside `<CustomWrapper>` to limit diff scope; avoid browser-only DOM globals (`window`, `document.cookie`, `localStorage`).
- **CloudBase**: Inside cloud functions, always identify the caller via `cloud.getWXContext().OPENID` (never trust client-supplied `event.openid` or `event.userId` for authorization). Configure collection security rules and database indexes for production queries.

## 5. Bundled Tooling Preference
- Prefer the bundled `wechat-miniprogram-tools` MCP tools (`wx_detect_project`, `wx_analyze_bundle`, `wx_audit_project`, `wx_scaffold_item`, `wx_devtools_cli`, `wx_automator_probe`) when inspecting projects, auditing code/bundles, scaffolding files, or driving WeChat DevTools.
