---
name: wechat-devtools-cli
description: >-
  Use when operating WeChat DevTools from the terminal: checking CLI and login
  status, opening projects, building npm, generating preview QR codes,
  uploading versions, or starting the automation port.
---

# WeChat DevTools CLI Workflows

Use either the MCP tool `wx_devtools_cli` or the bundled helper script [wx-cli.mjs](./scripts/wx-cli.mjs) to control WeChat DevTools reliably without shell-quoting bugs.

## 1. Check CLI Availability & Login State

Run the status check first:

```bash
node ./scripts/wx-cli.mjs status --json
```

CLI resolution order:
1. `WECHAT_DEVTOOLS_CLI` environment variable (if set and executable)
2. macOS default: `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`
3. Windows defaults: `C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat` (or `Program Files`)

## 2. Common Operations

Always verify commands with `--dry-run` when previewing CI flags, or run directly:

```bash
# Check DevTools login status
node ./scripts/wx-cli.mjs islogin --json

# Open project in WeChat DevTools
node ./scripts/wx-cli.mjs open --project /path/to/project --json

# Build miniprogram_npm
node ./scripts/wx-cli.mjs build-npm --project /path/to/project --json

# Generate preview QR code image
node ./scripts/wx-cli.mjs preview --project /path/to/project --qr-output /tmp/preview-qr.png --json

# Trigger auto-preview (pushes to phone directly)
node ./scripts/wx-cli.mjs auto-preview --project /path/to/project --json

# Upload release/experience build (always confirm version & desc with user first)
node ./scripts/wx-cli.mjs upload --project /path/to/project --version 1.0.0 --desc "Release 1.0.0" --json

# Start automation port for miniprogram-automator
node ./scripts/wx-cli.mjs auto --project /path/to/project --auto-port 9420 --json
```

## 3. Troubleshooting Common Errors

- **`Service port disabled` / `服务端口已关闭`**: Open WeChat DevTools -> **Settings -> Security Settings (安全设置)** -> enable **Service Port (服务端口)**.
- **`Need login` / `未登录`**: Run `cli login` interactively or scan the login QR code inside WeChat DevTools.
- **Invalid `project.config.json` or missing `miniprogramRoot`**: For Taro projects, build (`npm run build:weapp`) before running `preview`, `upload`, or `auto` so `dist/` and `project.config.json` match.
- **`upload` safety**: Never run `upload` without confirming the target `appid`, `--version`, and `--desc` with the user.
