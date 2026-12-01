# WeChat Mini Program Review & Compliance Checklist

Verify these items before uploading a release version for WeChat official review:

## 1. Privacy & User Data Compliance
- **Privacy Protocol**: Update the Privacy Protection Guidelines in WeChat MP Admin (`mp.weixin.qq.com`) to match every privacy-sensitive API used (location, clipboard, camera, album, phone number, avatar/nickname).
- **Local Privacy Check Flag**: Enable `"__usePrivacyCheck__": true` in `app.json` during local DevTools debugging to enforce privacy interception and test custom consent flows.
- **Complete Runtime Privacy Flow**:
  - Check status via `wx.getPrivacySetting` and proactively gate entry points with `wx.requirePrivacyAuthorize`.
  - Listen for interceptions via `wx.onNeedPrivacyAuthorization((resolve) => ...)` and display a custom privacy modal with a link to `wx.openPrivacyContract()`.
  - The modal's confirm button **must** use `<button open-type="agreePrivacyAuthorization" bindagreeprivacyauthorization="onAgree">` before calling `resolve({ buttonId, event: 'agree' })`.
- **`requiredPrivateInfos` & `permission`**:
  - Declare location/address APIs used in `app.json` `requiredPrivateInfos`: `getLocation`, `getFuzzyLocation`, `chooseLocation`, `chooseAddress`, `choosePoi`, `onLocationChange`, `startLocationUpdate`, `startLocationUpdateBackground`.
  - **Mutual exclusion**: `getFuzzyLocation` and `getLocation` **cannot** both be declared in `requiredPrivateInfos` (compile/runtime error). Prefer `getFuzzyLocation` when city/approximate location suffices because `getLocation` has strict category approval.
  - Pair with `permission` descriptions (`scope.userLocation` or `scope.userFuzzyLocation`) and MP Admin interface approval.
- **Login & Profile**: Do not block first-screen browsing with forced login unless core functionality strictly requires authentication. Do **not** rely on `wx.getUserInfo` or `wx.getUserProfile` — since Nov 8, 2022, `wx.getUserProfile` returns only a default gray avatar and `"微信用户"`. Use `wx.login` + `<button open-type="chooseAvatar">` + `<input type="nickname" />`, and upload the temporary `avatarUrl` returned by `chooseAvatar` to CDN/CloudBase Storage for persistence.

## 2. Network, Security & Content Safety
- **Domains**: Every `wx.request`, `wx.uploadFile`, `wx.downloadFile`, and `wx.connectSocket` host must use `https://` or `wss://` and be registered in MP Admin -> Development Settings -> Server Domains.
- **No Secrets**: Confirm zero `appSecret`, payment keys (`mch_key` / `apiV3Key`), admin tokens, or `miniprogram-ci` upload private keys (`private.<appid>.key`) exist anywhere in Mini Program source, config files, or git history.
- **UGC Moderation (`msgSecCheck` v2)**: If the app accepts user-generated text/images/comments/nicknames, run WeChat `msgSecCheck` v2 (passing required `openid`, `scene`: `1` profile / `2` comment / `3` forum / `4` social log, `version: 2`, and `content`) or `mediaCheckAsync` on your backend or CloudBase function before publishing.
- **Virtual Payments (iOS)**: Follow WeChat platform policy regarding virtual goods / digital subscriptions on iOS.

## 3. Functional Quality
- **Empty & Error States**: Handle network timeouts, empty lists, and permission denials gracefully with retry actions.
- **Debug Flags**: Remove test credentials, mock bypasses, and `vConsole` auto-enable flags from production builds.
- **Category & Scope Match**: Ensure app name, icon, description, and service category match actual implemented features.
