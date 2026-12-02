# WeChat Mini Program Plugin for Antigravity (`wechat-miniprogram`)

Full-lifecycle WeChat Mini Program development plugin for Google Antigravity, covering **Native MINA (WXML / WXSS / TypeScript)**, **Taro (React / Vue)**, **CloudBase (微信云开发)**, **WeChat DevTools CLI** automation, **bundle & compliance auditing**, and **miniprogram-automator E2E** testing.

面向 Google Antigravity 的微信小程序全生命周期开发插件，涵盖原生开发（WXML/WXSS/TS）、Taro（React/Vue）、微信云开发（CloudBase）、微信开发者工具 CLI、包体积/合规静态审计与端到端自动化测试。

---

## Included Components

### 1. On-Demand Rules (`rules/wechat-miniprogram.md`, `trigger: model_decision`)
- Per-package (`<= 2 MB` for main and each subpackage) & total package (`<= 20 MB`) guardrails, `lazyCodeLoading`, and subpackage strategy
- `setData` performance discipline, DOM/WXML/JSX nesting depth (Taro `baseLevel = 16` & Native WXML guardrails), and `wx:key` requirements
- Secret & compliance protection (`appSecret` / `private.<appid>.key` leakage, HTTPS/WSS, `requiredPrivateInfos`, privacy authorization, deprecated APIs)
- Taro (`CustomWrapper`, `*.config.ts`, `baseLevel` awareness) & CloudBase (`cloud.getWXContext().OPENID`) best practices

### 2. Skills (`skills/`)
| Skill | Purpose |
| :--- | :--- |
| `miniprogram-dev` | Native WXML / WXSS / TypeScript pages, components, lifecycle, subpackages, Skyline/Glass-easel, and review compliance |
| `taro-miniprogram` | Taro 3/4 (React & Vue) WeChat Mini Program architecture, hooks, interop, and optimization |
| `cloudbase-dev` | WeChat CloudBase (`wx.cloud`) cloud functions, cloud database, transactions, storage, CloudRun, and security rules |
| `wechat-devtools-cli` | Drive WeChat DevTools CLI (`status`, `islogin`, `open`, `build-npm`, `preview`, `auto-preview`, `upload`, `auto`) via MCP or Node helper |
| `miniprogram-e2e-testing` | Write and run repeatable E2E tests with `miniprogram-automator` |

### 3. Specialized Subagents (`agents/`)
- **`miniprogram-reviewer`**: Read-only security, privacy compliance, `setData`, and maintainability reviewer outputting `P0`/`P1`/`P2` findings with file & line citations.
- **`miniprogram-perf-doctor`**: Diagnoses 2 MB / 20 MB bundle limits, oversized local assets, `miniprogram_npm` bloat, DOM/JSX/WXML nesting depth & Taro `baseLevel` risks, and `setData`/Skyline bottlenecks.

### 4. Zero-Dependency Local MCP Server (`mcp-server/server.mjs`)
Configured via `mcp_config.json` (`wechat-miniprogram-tools`), using pure Node.js built-ins (`>= 18`):
- `wx_detect_project`: Inspect project stack, configs, pages, subpackages, Taro `baseLevel`, renderer, and DevTools CLI availability
- `wx_analyze_bundle`: Measure Main Package vs Subpackage sizes (raw disk, code-minified estimate, and package-stream gzip/brotli) against 2,048 KB / 20,480 KB limits, detect dev unminified builds & `.map` sourcemaps, and locate oversized assets
- `wx_audit_project`: Scan for security, privacy, config, `setData` / WXML anti-patterns, and DOM/JSX/WXML nesting depth (`domNesting`, Taro `baseLevel`, list-loop depth, redundant wrappers)
- `wx_scaffold_item`: Generate Native pages/components, Taro React/Vue pages, and CloudBase cloud functions
- `wx_devtools_cli`: Execute WeChat DevTools CLI commands safely across macOS and Windows
- `wx_automator_probe`: Check `miniprogram-automator`, DevTools CLI, and automation port readiness, plus generate E2E test templates

---

## Prerequisites

- **Node.js >= 18** (for the MCP server and CLI helper scripts; zero `npm install` required).
  - **macOS (`nvm` / `fnm` / `volta`) note**: GUI-launched apps like Antigravity may not inherit shell-only PATH updates from `~/.zshrc`. Ensure a `node >= 18` binary is available on the system/GUI `PATH` (for example `/opt/homebrew/bin/node` or `/usr/local/bin/node`) if the MCP server fails to start.
- **WeChat DevTools** *(optional — required only for `wechat-devtools-cli` and `miniprogram-automator` execution)*:
  - Enable **Settings -> Security Settings -> Service Port (服务端口)** in WeChat DevTools.
  - **Default CLI locations**:
    - **macOS**: `/Applications/wechatwebdevtools.app/Contents/MacOS/cli` (also checks `~/Applications/...`)
    - **Windows**: `C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat` (or `C:\Program Files\Tencent\微信web开发者工具\cli.bat`)
  - **Custom CLI path (`WECHAT_DEVTOOLS_CLI`)**:
    - macOS / Linux: `export WECHAT_DEVTOOLS_CLI="/path/to/cli"`
    - Windows (PowerShell): `$env:WECHAT_DEVTOOLS_CLI = "C:\path\to\cli.bat"` *(or set it in System Environment Variables for GUI sessions)*

---

## Installation & Management

### CLI Installation (Local Directory)

```bash
agy plugin validate --strict .
agy plugin install .
agy plugin list
```

### Antigravity UI (`/plugin`)

- Open `/plugin` in Antigravity CLI or navigate to **Customizations -> Plugins** in Antigravity App.
- Click **+ Install from local directory...** (or search **WeChat Mini Program** in the Marketplace once published).

### Update, Toggle & Uninstall

- Editing a local checkout does **not** auto-sync `~/.gemini/config/plugins/wechat-miniprogram`; re-run `agy plugin install .` (or install from a clean `git archive` export) to apply updates.
- Enable, disable, or remove via CLI:
  ```bash
  agy plugin disable wechat-miniprogram
  agy plugin enable wechat-miniprogram
  agy plugin uninstall wechat-miniprogram
  ```

### Verify MCP Server Connection

Open **Additional Options (...) > MCP Servers** (or run `/mcp`) and confirm **`wechat-miniprogram-tools`** is connected and exposes all 6 `wx_*` tools.

---

## Example Prompts

- *"Audit my WeChat Mini Program for bundle size, setData issues, and review compliance"*
- *"Detect my Mini Program stack (Native or Taro) and scaffold a TypeScript subpackage page"*
- *"Check WeChat DevTools CLI and E2E automator readiness, then build npm and preview"*

---

## Privacy & Safety

- **100% local & zero telemetry**: `wechat-miniprogram-tools` runs locally over stdio using Node.js built-ins only—no analytics, telemetry, or external network requests.
- **Upload confirmation guardrail**: `wechat-devtools-cli` requires explicit user confirmation of target `appid`, `version`, and `desc` before executing `upload`.

## Optional Workspace-Local Hook Recipe

This plugin intentionally ships **no global `hooks.json`** so it never adds synchronous per-tool-call overhead or shell dependency to non-WeChat workspaces. If your team wants hard confirmation gating inside a specific Mini Program repository, add a workspace-local `.agents/hooks.json` in that project:

```json
{
  "wechat-upload-gate": {
    "PreToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "node ./scripts/check-wechat-upload.mjs",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

Have `./scripts/check-wechat-upload.mjs` read the `PreToolUse` JSON payload from `stdin` and output `{"decision":"force_ask","reason":"Confirm WeChat Mini Program upload target appid, version, and description."}` when `toolCall.args.CommandLine` invokes a DevTools `upload` command (and `{"decision":"allow"}` otherwise).

---

See [PUBLISHING.md](./PUBLISHING.md) for Antigravity Marketplace & self-hosted team distribution instructions.
