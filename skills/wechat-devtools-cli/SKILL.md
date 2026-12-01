---
name: wechat-devtools-cli
description: >-
  Use when operating WeChat DevTools from the terminal or configuring headless
  CI/CD builds (微信开发者工具、预览二维码、上传体验版、构建 npm、miniprogram-ci
  自动化发布): checking CLI/login status, opening projects, building npm,
  generating preview QR codes, uploading versions, or starting the automation
  port.
---

# WeChat DevTools CLI & `miniprogram-ci` Workflows

Prefer the bundled **`wx_devtools_cli`** MCP tool for all local WeChat DevTools operations. Use the bundled helper script [wx-cli.mjs](./scripts/wx-cli.mjs) only as a fallback when MCP is unavailable, and use **`miniprogram-ci`** for headless Linux CI/CD pipelines.

## 1. Primary Path: `wx_devtools_cli` MCP Tool

Start with `status` and `islogin`, and pass `dryRun: true` whenever you want to verify resolved paths and arguments before executing.

| Action (`action`) | Required Args | Optional Args | Purpose |
| :--- | :--- | :--- | :--- |
| `status` | — | — | Detect CLI path and platform |
| `islogin` | — | `timeoutMs` | Check whether DevTools is signed in |
| `open` | `projectPath` | `timeoutMs`, `dryRun` | Open project in DevTools GUI |
| `build-npm` | `projectPath` | `timeoutMs`, `dryRun` | Build `miniprogram_npm` |
| `preview` | `projectPath` | `qrOutputPath`, `infoOutputPath`, `timeoutMs`, `dryRun` | Generate preview QR code |
| `auto-preview` | `projectPath` | `infoOutputPath`, `timeoutMs`, `dryRun` | Push live preview to phone |
| `upload` | `projectPath` | `version`, `desc`, `timeoutMs`, `dryRun` | Upload release/experience build |
| `auto` | `projectPath` | `autoPort` (default `9420`), `timeoutMs`, `dryRun` | Start automation WebSocket port |

- **Path safety**: Relative `qrOutputPath` and `infoOutputPath` values resolve inside `projectPath` (paths escaping `projectPath` are rejected).
- **Upload safety**: Never run `upload` without first confirming target `appid`, `version`, and `desc` with the user.

Example MCP calls:
- Check CLI availability: `wx_devtools_cli({ action: "status" })`
- Generate preview QR inside project: `wx_devtools_cli({ action: "preview", projectPath: "/abs/path/to/project", qrOutputPath: "tmp/preview-qr.png" })`
- Start automation port: `wx_devtools_cli({ action: "auto", projectPath: "/abs/path/to/project", autoPort: 9420 })`

CLI binary resolution order:
1. `WECHAT_DEVTOOLS_CLI` environment variable (must point to an existing file)
2. macOS defaults: `/Applications/wechatwebdevtools.app/Contents/MacOS/cli` or `~/Applications/wechatwebdevtools.app/Contents/MacOS/cli`
3. Windows defaults: `%ProgramFiles(x86)%\Tencent\微信web开发者工具\cli.bat` or `%ProgramFiles%\Tencent\微信web开发者工具\cli.bat`

## 2. Fallback Script (`wx-cli.mjs`)

Because terminal commands run in the **user's workspace CWD** (not the plugin skill folder), **never run `node ./scripts/wx-cli.mjs`**. Resolve `<skill-dir>` from this `SKILL.md` file's absolute path first:

```bash
node "<skill-dir>/scripts/wx-cli.mjs" status --json
node "<skill-dir>/scripts/wx-cli.mjs" build-npm --project "/abs/path/to/project" --json
node "<skill-dir>/scripts/wx-cli.mjs" preview --project "/abs/path/to/project" --qr-output "/abs/path/to/project/preview-qr.png" --json
node "<skill-dir>/scripts/wx-cli.mjs" upload --project "/abs/path/to/project" --version 1.0.0 --desc "Release 1.0.0" --dry-run --json
```

## 3. Local DevTools CLI vs Headless CI/CD (`miniprogram-ci`)

- **WeChat DevTools CLI** requires the desktop GUI app installed and signed in (macOS/Windows only). It **cannot** run on headless Linux CI runners (GitHub Actions, GitLab CI, Jenkins).
- For **headless CI/CD**, use WeChat's official **`miniprogram-ci`** package (`ci.packNpm`, `ci.preview`, `ci.upload` or CLI `miniprogram-ci upload --pp <dir> --pkp <private-key> --appid <id> --uv <ver> --desc "<desc>" -r 1`):
  1. Generate the code upload key in **MP Admin -> Development Management -> Development Settings** and whitelist your CI runner IPs.
  2. Inject `private.<appid>.key` from CI secrets at runtime — **never commit `private.*.key` to git**.
  3. For Taro projects, build (`npm run build:weapp`) before invoking `miniprogram-ci` against `miniprogramRoot` (e.g., `dist/` or `dist/weapp`).

## 4. Troubleshooting Common Errors

- **`Service port disabled` / `服务端口已关闭`**: Open WeChat DevTools -> **Settings -> Security Settings (安全设置)** -> enable **Service Port (服务端口)**.
- **`Need login` / `未登录`**: `login` is **not** a `wx_devtools_cli` or `wx-cli.mjs` action — sign in inside the WeChat DevTools GUI or run the resolved DevTools CLI binary directly (`"<cli-path>" login`) interactively.
- **Invalid `project.config.json` or missing `miniprogramRoot`**: For Taro projects, run `npm run build:weapp` before `preview`, `upload`, or `auto` so compiled output (`dist/` or `dist/weapp`) matches `project.config.json`.
