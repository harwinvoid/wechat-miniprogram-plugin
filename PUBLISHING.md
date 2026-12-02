# Publishing `wechat-miniprogram` to Antigravity Marketplace

This guide covers strict validation, clean packaging, team/self-hosted distribution, and submitting to the official **Antigravity Marketplace**.

---

## 1. Pre-Publish Validation Checklist

Run strict validation from the plugin root (or pass a directory, `.zip`, GitHub URL, or `marketplace.json`):

```bash
agy plugin validate --strict .
agy plugin validate --strict --json .
```

Verify all Marketplace requirements are satisfied:
- `agy plugin validate --strict .` exits `0` with **0 errors and 0 warnings**.
- `plugin.json` uses lowercase kebab-case `name` (`wechat-miniprogram`) and contains `displayName`, `version`, concise bilingual `description` (`<= 160` chars), `logo`, `category`, `license`, `keywords`, `author`, and `suggestedPrompts` (3 items).
- Before submitting to the official Marketplace, publish the Git repository to GitHub and populate real `https://` URLs for `homepage`, `repository`, and `author.url` in `plugin.json` (never commit placeholder `<owner>` URLs).
- `logo` points to a local 1:1 square asset (`assets/logo.svg`, `128x128` with ~10% built-in margin, clean stroke separation with zero overlap, and crisp legibility at `24px–48px` on light/dark themes).
- Every `skills/<dir>/SKILL.md` has matching frontmatter `name` == `<dir>` and stays under `24,000` bytes.
- `README.md` and `LICENSE` exist at the plugin root.
- Zero bundled `node_modules/`, `.env*`, or temporary artifacts are tracked in git or release archives.

---

## 2. Local Installation & Smoke Test

```bash
agy plugin install .
agy plugin list --json
```

> **Clean-install hygiene tip:** Running `agy plugin install .` directly on a Git working tree copies `.git/` into `~/.gemini/config/plugins/wechat-miniprogram/`. For a lean local install without Git history or config metadata, export a clean archive with `git archive` first (see Option C) and install from the extracted directory.

Confirm `wechat-miniprogram` is listed, `enabled: true`, and exposes:
- `skills` (5): `miniprogram-dev`, `taro-miniprogram`, `cloudbase-dev`, `wechat-devtools-cli`, `miniprogram-e2e-testing`
- `agents` (2): `miniprogram-reviewer`, `miniprogram-perf-doctor`
- `rules` (1): `wechat-miniprogram.md` (`trigger: model_decision`)
- `mcpServers` (1): `wechat-miniprogram-tools`
- `hooks` (0): none bundled globally by design

---

## 3. Distribution Options

### Option A: Official Antigravity Marketplace Submission
1. Push this repository to a public GitHub repository, update `plugin.json` with the real `https://` `homepage`, `repository`, and `author.url` values, and re-run `agy plugin validate --strict .`.
2. Re-validate the published target directly:
   ```bash
   agy plugin validate --strict https://github.com/<owner>/<repo>
   ```
3. Submit the repository URL and metadata via the official **Antigravity Marketplace Partner Intake** channel on `https://antigravity.google`.
4. Once published, share the official installation commands and deep links:
   - **CLI install**: `agy plugin install wechat-miniprogram@antigravity-plugins-partners`
   - **Antigravity App deep link**: `antigravity://plugin/wechat-miniprogram?marketplace=antigravity-plugins-partners`
   - **Web catalog card**: `https://antigravity.google/docs/marketplace/?plugin=wechat-miniprogram#browse-marketplace-plugins`

### Option B: Self-Hosted / Team Sharing

Choose the sharing workflow that best fits your team:

1. **Workspace `.agents/plugins.json` (Recommended for repos):**
   Commit a clean copy (without `.git/`) inside your repository (for example, `tools/antigravity/plugins/wechat-miniprogram/`) and register it in `.agents/plugins.json`:
   ```json
   {
     "entries": [
       { "path": "tools/antigravity/plugins" }
     ]
   }
   ```
   > **Path containment note:** Workspace `.agents/plugins.json` entries must remain contained inside the workspace/repository root (do not traverse outside with `..`). For machine-local shared folders outside a repo, register them in `~/.gemini/config/plugins.json` instead.

2. **Vendored Workspace Plugin:**
   Place a clean export directly at `.agents/plugins/wechat-miniprogram/` inside a project repository so teammates discover it automatically upon cloning.

3. **Direct Directory or Release Archive Install:**
   Share a clean `.zip` release archive (Option C) or repository clone; teammates install via:
   ```bash
   agy plugin install /path/to/wechat-miniprogram
   ```
   Or open `/plugin` in Antigravity and choose **+ Install from local directory...**.

4. **Validating a `marketplace.json` Catalog:**
   If your organization maintains a `marketplace.json` catalog file, validate every plugin entry in strict mode before publishing:
   ```bash
   agy plugin validate --strict ./marketplace.json
   ```

### Option C: Clean Distributable `.zip` Archive
Package with `git archive` (works cross-platform on macOS, Linux, and Windows, excludes `.git/`, and guarantees untracked or `.gitignore`-d files such as `.env*`, `tmp/`, and `coverage/` are never bundled), then validate the archive directly:

```bash
git archive --format=zip --output=wechat-miniprogram-1.1.0.zip HEAD
agy plugin validate --strict wechat-miniprogram-1.1.0.zip
```
