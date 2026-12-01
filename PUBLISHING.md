# Publishing `wechat-miniprogram` to Antigravity Marketplace

This guide covers strict validation, packaging, self-hosted distribution, and submitting to the official **Antigravity Marketplace**.

---

## 1. Pre-Publish Validation Checklist

Run strict validation from the plugin root (or pass the path / zip / GitHub URL):

```bash
agy plugin validate --strict .
```

Verify all Marketplace requirements are satisfied:
- `agy plugin validate --strict .` exits `0` with **0 errors and 0 warnings**.
- `plugin.json` uses lowercase kebab-case `name` (`wechat-miniprogram`) and contains `displayName`, `version`, `description`, `logo`, `author`, and `suggestedPrompts` (3 items).
- `logo` points to a local 1:1 square asset (`assets/logo.svg`, >= 128x128 with ~10% built-in margin and strong contrast on light/dark themes).
- Every `skills/<dir>/SKILL.md` has matching frontmatter `name` == `<dir>` and stays under 24,000 bytes.
- `README.md` and `LICENSE` exist at the plugin root.
- Zero bundled `node_modules/` or temporary artifacts are tracked in git or release archives.

---

## 2. Local Installation & Smoke Test

```bash
agy plugin install .
agy plugin list --json
```

Confirm `wechat-miniprogram` is listed, `enabled: true`, and exposes:
- `skills`: `miniprogram-dev`, `taro-miniprogram`, `cloudbase-dev`, `wechat-devtools-cli`, `miniprogram-e2e-testing`
- `agents`: `miniprogram-reviewer`, `miniprogram-perf-doctor`
- `rules`: `AGENTS.md`
- `mcpServers`: `wechat-miniprogram-tools`

---

## 3. Distribution Options

### Option A: Official Antigravity Marketplace Submission
1. Push this repository to a public GitHub repository (or prepare a clean release `.zip`).
2. Re-validate the published target directly:
   ```bash
   agy plugin validate --strict https://github.com/<owner>/<repo>
   ```
3. Submit the repository URL (and metadata) via the official **Antigravity Marketplace Partner Intake Form** / submission channel on `https://antigravity.google`.

### Option B: Self-Hosted / Team `marketplace.json` Catalog
Host a `marketplace.json` catalog file on GitHub or an internal HTTPS server so teammates can install via `agy plugin install wechat-miniprogram@<marketplace-name>`:

```json
{
  "name": "team-marketplace",
  "plugins": [
    {
      "name": "wechat-miniprogram",
      "source": "https://github.com/<owner>/wechat-miniprogram-plugin",
      "description": "Full-lifecycle WeChat Mini Program development plugin for Antigravity."
    }
  ]
}
```

Validate the catalog and generate an install link:

```bash
agy plugin validate --strict ./marketplace.json
agy plugin link team-marketplace wechat-miniprogram
```

### Option C: Distributable `.zip` Archive
Package cleanly without `.git` or ignored files and validate the archive directly:

```bash
zip -r wechat-miniprogram-1.0.0.zip . -x "*.git*" "*.DS_Store" "*node_modules*" "*.zip"
agy plugin validate --strict wechat-miniprogram-1.0.0.zip
```
