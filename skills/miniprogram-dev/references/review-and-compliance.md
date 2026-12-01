# WeChat Mini Program Review & Compliance Checklist

Verify these items before uploading a release version for WeChat official review:

## 1. Privacy & User Data Compliance
- **Privacy Protocol**: Update the Privacy Protection Guidelines in WeChat MP Admin (`mp.weixin.qq.com`) to match every API used.
- **Runtime Privacy Authorization**: Handle `wx.getPrivacySetting` and `wx.onNeedPrivacyAuthorization` before invoking privacy-sensitive APIs (clipboard, location, camera, album, phone number).
- **`requiredPrivateInfos`**: Declare location/address APIs (`getLocation`, `chooseLocation`, `chooseAddress`, `choosePoi`, `onLocationChange`, `startLocationUpdate`, `startLocationUpdateBackground`) in `app.json`.
- **Login & Profile**: Do not block first-screen browsing with forced login unless core functionality strictly requires authentication. Do not rely on deprecated `wx.getUserInfo` / `wx.getUserProfile` popups; use `open-type="chooseAvatar"` and `<input type="nickname" />`.

## 2. Network, Security & Content Safety
- **Domains**: Every `wx.request`, `wx.uploadFile`, `wx.downloadFile`, and `wx.connectSocket` host must use `https://` or `wss://` and be registered in MP Admin -> Development Settings -> Server Domains.
- **No Secrets**: Confirm zero `appSecret`, payment keys, or admin credentials exist anywhere in Mini Program source or config files.
- **UGC Moderation**: If the app accepts user-generated text/images/comments, run WeChat `msgSecCheck` / `mediaCheckAsync` on your backend or CloudBase function before publishing content.
- **Virtual Payments (iOS)**: Follow WeChat platform policy regarding virtual goods / digital subscriptions on iOS.

## 3. Functional Quality
- **Empty & Error States**: Handle network timeouts, empty lists, and permission denials gracefully with retry actions.
- **Debug Flags**: Remove test credentials, mock bypasses, and `vConsole` auto-enable flags from production builds.
- **Category & Scope Match**: Ensure app name, icon, description, and service category match actual implemented features.
