# WeChat Mini Program Plugin for Antigravity (`wechat-miniprogram`)

Full-lifecycle WeChat Mini Program development plugin for Google Antigravity, covering **Native MINA (WXML / WXSS / TypeScript)**, **Taro (React / Vue)**, **CloudBase (微信云开发)**, **WeChat DevTools CLI** automation, **bundle & compliance auditing**, and **miniprogram-automator E2E** testing.

面向 Google Antigravity 的微信小程序全生命周期开发插件，涵盖原生开发（WXML/WXSS/TS）、Taro（React/Vue）、微信云开发（CloudBase）、微信开发者工具 CLI、包体积/合规静态审计与端到端自动化测试。

---

## Included Components

### 1. Always-On Rules (`rules/AGENTS.md`)
- Main package (<= 2 MB) & total package (<= 20 MB) guardrails, `lazyCodeLoading`, and subpackage strategy
- `setData` performance discipline and `wx:key` requirements
- Secret & compliance protection (`appSecret` leakage, HTTPS/WSS, `requiredPrivateInfos`, privacy authorization, deprecated APIs)
- Taro (`CustomWrapper`, `*.config.ts`) & CloudBase (`cloud.getWXContext().OPENID`) best practices

### 2. Skills (`skills/`)
| Skill | Purpose |
| :--- | :--- |
| `miniprogram-dev` | Native WXML / WXSS / TypeScript pages, components, lifecycle, subpackages, and review compliance |
| `taro-miniprogram` | Taro 3/4 (React & Vue) WeChat Mini Program architecture, hooks, interop, and optimization |
| `cloudbase-dev` | WeChat CloudBase (`wx.cloud`) cloud functions, cloud database, transactions, storage, and security rules |
| `wechat-devtools-cli` | Drive WeChat DevTools CLI (`status`, `islogin`, `open`, `build-npm`, `preview`, `auto-preview`, `upload`, `auto`) via bundled Node helper |
| `miniprogram-e2e-testing` | Write and run repeatable E2E tests with `miniprogram-automator` |

### 3. Specialized Subagents (`agents/`)
- **`miniprogram-reviewer`**: Security, privacy compliance, `setData`, and maintainability reviewer outputting `P0`/`P1`/`P2` findings with file & line citations.
- **`miniprogram-perf-doctor`**: Diagnoses 2 MB / 20 MB bundle limits, oversized local assets, `miniprogram_npm` bloat, `setData` bottlenecks, and subpackage/Skyline optimizations.

### 4. Zero-Dependency Local MCP Server (`mcp-server/server.mjs`)
Configured via `mcp_config.json` (`wechat-miniprogram-tools`), using pure Node.js built-ins (`>= 18`):
- `wx_detect_project`: Inspect project stack, configs, pages, subpackages, and DevTools CLI availability
- `wx_analyze_bundle`: Measure Main Package vs Subpackage sizes against 2 MB / 20 MB limits and locate oversized assets
- `wx_audit_project`: Scan for security, privacy, config, and `setData` / WXML anti-patterns
- `wx_scaffold_item`: Generate Native pages/components, Taro React/Vue pages, and CloudBase cloud functions
- `wx_devtools_cli`: Execute WeChat DevTools CLI commands safely via `execFile`
- `wx_automator_probe`: Check `miniprogram-automator`, DevTools CLI, and automation port readiness, plus generate E2E test templates

---

## Prerequisites

- **Node.js >= 18** (for the MCP server and CLI helper scripts; zero `npm install` required)
- **WeChat DevTools** (optional, required only for `wechat-devtools-cli` / `miniprogram-automator` execution):
  - Enable **Settings -> Security Settings -> Service Port (服务端口)** in WeChat DevTools.
  - Set `WECHAT_DEVTOOLS_CLI` if installed in a non-default location.

---

## Local Installation

```bash
agy plugin validate --strict .
agy plugin install .
agy plugin list
```

## Example Prompts

- *"Audit my WeChat Mini Program for bundle size, setData issues, and review compliance"*
- *"Scaffold a new WeChat Mini Program page or Taro page with TypeScript and subpackage config"*
- *"Build npm and generate a preview QR code via WeChat DevTools CLI"*

See [PUBLISHING.md](./PUBLISHING.md) for Antigravity Marketplace & self-hosted distribution instructions.
