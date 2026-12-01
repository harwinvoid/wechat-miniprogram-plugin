---
name: miniprogram-dev
description: >-
  Use when developing, scaffolding, debugging, or auditing native WeChat Mini
  Programs (WXML, WXSS, TypeScript/JavaScript, app.json, custom components,
  subpackages, and WeChat review compliance).
---

# Native WeChat Mini Program Development

Use this skill for native MINA (`WXML` / `WXSS` / `TS` or `JS`) Mini Program workflows.

## 1. Inspect the Project First

Call `wx_detect_project` with the project path to confirm:
- `miniprogramRoot` and `project.config.json` settings (`appid`, `compileType`, `libVersion`, `packOptions`)
- Configured `pages`, `subPackages`, `tabBar`, and `usingComponents`
- Whether TypeScript, `miniprogram_npm`, or CloudBase is active

## 2. Scaffold New Pages and Components

Use `wx_scaffold_item` instead of hand-writing boilerplate:
- `kind: "native-page"` (optionally with `subpackage`) creates `.ts`, `.wxml`, `.wxss`, `.json` and returns the exact `app.json` entry to add.
- `kind: "native-component"` creates a `Component({...})` module with `properties`, `data`, `lifetimes`, and `methods`.

After scaffolding:
1. Register the page route in `app.json` (`pages` or `subPackages[].pages`).
2. Add any referenced custom components to `usingComponents` in the page/app `.json`.

## 3. Component & Lifecycle Rules

- Prefer `Component()` (including page-level components for complex pages) with explicit `properties`, `observers`, and `lifetimes` (`attached`, `detached`).
- Set `options: { styleIsolation: 'apply-shared' }` (or `'isolated'`) deliberately; never rely on accidental global style leakage.
- Share cross-component logic via `Behavior` rather than mutating `getApp().globalData` directly from templates.
- Read [Lifecycle & Component Patterns](./references/lifecycle-and-components.md) when designing complex component trees, `relations`, `behaviors`, or Skyline worklets.

## 4. Subpackages & Performance

- Keep the main package strictly <= 2 MB and total packages <= 20 MB.
- Enable `"lazyCodeLoading": "requiredComponents"` in `app.json`.
- Move secondary user flows into `subPackages` and configure `preloadRule` for predictable transitions.
- Read [Performance & Subpackage Guide](./references/performance-and-subpackage.md) for `setData` optimization, `IntersectionObserver`, and async subpackage loading.

## 5. Pre-Submission Audit & Verification

Before shipping or submitting to WeChat review:
1. Run `wx_audit_project` to catch `appSecret` leaks, insecure `http://` URLs, missing `wx:key`, `setData` in loops/`onPageScroll`, missing `requiredPrivateInfos`, and missing page files.
2. Run `wx_analyze_bundle` to verify main/subpackage sizes and detect oversized local images or `miniprogram_npm` bloat.
3. Consult [WeChat Review & Compliance Checklist](./references/review-and-compliance.md) before submitting for review.
