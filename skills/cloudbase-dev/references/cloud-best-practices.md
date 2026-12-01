# CloudBase Production Best Practices

## 1. Database Security Rules
- **User-owned records**: Restrict direct client reads/writes with:
  ```json
  {
    "read": "doc._openid == auth.openid",
    "write": "doc._openid == auth.openid"
  }
  ```
- **Admin / shared resources**: Set `"write": false` on the collection and perform all mutations inside validated cloud functions using `cloud.getWXContext().OPENID`.

## 2. Cold Start & Dependency Hygiene
- Keep each cloud function's `node_modules` lean; avoid sharing giant monorepo dependencies inside a function folder.
- Enable **Install dependencies in cloud (云端安装依赖)** when uploading from WeChat DevTools to avoid cross-OS native binary mismatches (`macOS` vs `Linux` container).
- Use `cloud.DYNAMIC_CURRENT_ENV` instead of hardcoding environment IDs inside individual functions so dev/staging/prod environments stay decoupled.

## 3. Cloud Storage Hygiene
- Organize `cloudPath` predictably: `uploads/${userId}/${Date.now()}-${filename}`.
- Delete superseded files via `wx.cloud.deleteFile` / `cloud.deleteFile` when users replace avatars or attachments.
- Prefer passing `fileID` directly to `<image src="cloud://...">` inside WeChat Mini Programs instead of generating unnecessary temporary HTTPS URLs.
