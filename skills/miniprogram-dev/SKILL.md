---
name: miniprogram-dev
description: >-
  Use when developing, scaffolding, debugging, or auditing native WeChat Mini
  Programs (微信小程序、WXML、WXSS、TypeScript、Skyline、glass-easel、分包、
  隐私授权): app.json, custom components, subpackages, and review compliance.
---

# Native WeChat Mini Program Development

Use this skill for native MINA (`WXML` / `WXSS` / `TS` or `JS`) Mini Program workflows.

## 1. Inspect the Project First

Call `wx_detect_project` with `projectPath` to confirm:
- `miniprogramRoot` (`miniprogramRootExists`) and `project.config.json` settings (`appid`, `compileType`, `libVersion`, `packOptions`)
- `renderer` (`webview` vs `skyline`), `pages`, `subPackages`, `tabBarCount`, and `usingComponents` count
- Whether TypeScript (`tsconfig.json`), `miniprogram_npm`, or CloudBase is active

Read `app.json` or `project.config.json` directly whenever you need full `tabBar.list` entries, exact `usingComponents` mappings, or `rendererOptions`.

## 2. Scaffold New Pages and Components

Use `wx_scaffold_item` instead of hand-writing boilerplate:
- `kind: "native-page"` (optionally with `subpackage`) adapts `.ts` or `.js` based on `tsconfig.json`, creates script + `.wxml`, `.wxss`, `.json`, and returns the exact `app.json` entry to add.
- `kind: "native-component"` creates a `Component({...})` module with `options`, `properties`, `data`, `lifetimes`, and `methods`.

After scaffolding:
1. Register the page route in `app.json` (`pages` or `subPackages[].pages`).
2. Add any referenced custom components to `usingComponents` in the page/app `.json`.
3. For TypeScript projects, ensure `miniprogram-api-typings` is installed in `devDependencies` with `"types": ["miniprogram-api-typings"]` in `tsconfig.json` (and remove conflicting legacy `typeRoots: ["./typings"]`).

## 3. Component & Lifecycle Rules

- Prefer `Component()` (including page-level components for complex pages) with explicit `properties`, `observers`, and `lifetimes` (`attached`, `detached`).
- Set `options: { styleIsolation: 'apply-shared' }` (or `'isolated'`) deliberately; never rely on accidental global style leakage.
- Share cross-component logic via `Behavior` rather than mutating `getApp().globalData` directly from templates.
- Read [Lifecycle & Component Patterns](./references/lifecycle-and-components.md) for `relations`, `behaviors`, `glass-easel` component framework differences, and `miniprogram-api-typings` TypeScript setup.

## 4. Subpackages, Skyline & Performance

- Keep **each individual package (the main package and every subpackage) <= 2 MB** and combined total packages **<= 20 MB**.
- Enable `"lazyCodeLoading": "requiredComponents"` in `app.json`.
- Move secondary user flows into `subPackages` and configure `preloadRule` for predictable transitions.
- Read [Performance & Subpackage Guide](./references/performance-and-subpackage.md) for `setData` optimization, `IntersectionObserver`, async subpackage loading (`componentPlaceholder` / `require.async`), and Skyline rendering + worklets.

## 5. Pre-Submission Audit & Verification

Before shipping or submitting to WeChat review:
1. Run `wx_audit_project` to catch secret/`private.*.key` leaks, insecure `http://`/`ws://` URLs, missing/empty `wx:key`, `setData` in loops/`onPageScroll`, deep WXML/list nesting (`PERF_DOM_DEEP_NESTING`, `PERF_LIST_ITEM_DEEP_NESTING`, `PERF_REDUNDANT_WRAPPER`), missing `requiredPrivateInfos`, broken `getUserProfile`, and missing page files.
2. Run `wx_analyze_bundle` to verify main/subpackage sizes against the 2 MB / 20 MB limits and detect oversized local assets or `miniprogram_npm` bloat.
3. Consult [WeChat Review & Compliance Checklist](./references/review-and-compliance.md) before submitting for review.
