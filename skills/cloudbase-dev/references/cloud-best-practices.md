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

## 2. Environment Isolation & Cold-Start Hygiene
- **Client vs Server env config**: Map client `wx.cloud.init({ env })` explicitly using `wx.getAccountInfoSync().miniProgram.envVersion` (`develop` / `trial` / `release`). Use `cloud.DYNAMIC_CURRENT_ENV` **only inside cloud functions (`wx-server-sdk`)** — it fails on the client side.
- Keep each cloud function's `node_modules` lean; avoid copying monorepo dependencies into a function folder.
- Enable **Install dependencies in cloud (云端安装依赖)** when uploading from WeChat DevTools to avoid cross-OS native binary mismatches (`macOS` vs `Linux` container).

## 3. Cloud Storage Hygiene
- Organize `cloudPath` predictably: `uploads/${userId}/${Date.now()}-${filename}`.
- Delete superseded files via `wx.cloud.deleteFile` / `cloud.deleteFile` when users replace avatars or attachments.
- Prefer passing `fileID` directly to `<image src="cloud://...">` inside WeChat Mini Programs instead of generating unnecessary temporary HTTPS URLs.

## 4. Common CloudBase & CloudRun Error Codes

| Error Code | Typical Cause | Remediation |
| :--- | :--- | :--- |
| **`-504002`** | Cloud function runtime exception or missing `node_modules` | Inspect cloud function logs; re-deploy with **cloud-side dependency install** enabled. |
| **`-504003`** | Cloud function execution timed out (default 3 s) | Add DB indexes, trim cold-start imports, or increase timeout (up to 20 s / 60 s) in console/config. |
| **`-502005`** | Database collection does not exist in target env | Create the collection in the active environment ID and verify `envVersion` mapping. |
| **`102002`** | `wx.cloud.callContainer` request timeout (15 s max) | Usually container cold start; set **min instances >= 1** in CloudRun console for prod services. |
