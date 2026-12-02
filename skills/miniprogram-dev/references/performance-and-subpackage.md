# Performance, Subpackages & Skyline Optimization

## Package Size Limits & Splitting

- **Per-package cap (main package AND every subpackage)**: **2 MB** (2,097,152 bytes)
- **Total package cap**: **20 MB** (20,971,520 bytes)
- **Always enable**:
  ```json
  {
    "lazyCodeLoading": "requiredComponents"
  }
  ```

### Subpackage Configuration (`app.json`)
```json
{
  "pages": ["pages/index/index", "pages/profile/profile"],
  "subPackages": [
    {
      "root": "packages/checkout",
      "name": "checkout",
      "pages": ["pages/cart/cart", "pages/pay/pay"]
    }
  ],
  "preloadRule": {
    "pages/index/index": {
      "network": "all",
      "packages": ["checkout"]
    }
  }
}
```
- Use `"independent": true` on self-contained entry subpackages (e.g., marketing landing pages) that must open without downloading the main package.
- Use **subpackage async loading (分包异步化)** when the main package or another subpackage needs a heavy component or module from a subpackage:
  - **Async custom components**: declare `"componentPlaceholder": { "heavy-chart": "view" }` alongside `"usingComponents"` in `.json`.
  - **Async cross-subpackage JS**: use `require.async('../packages/chart/util.js').then((mod) => ...)` (Promise) or callback `require('../packages/chart/util.js', (mod) => ..., (err) => ...)`.

## `setData` Optimization

1. **Minimize payload & frequency**: Keep each `setData` payload compact and avoid sending unchanged arrays/objects.
2. **Use path updates**:
   ```ts
   this.setData({ [`items[${index}].selected`]: true });
   ```
3. **Avoid `setData` in loops**: Build a single patch object or batch updates before calling `setData` once.
4. **Never drive scroll animations with `setData` in `onPageScroll`**: Use `IntersectionObserver` for visibility/sticky triggers, or WXS (`<wxs>`) / Skyline worklets for frame-accurate gesture/scroll UI.
5. **Virtualize long lists**: Render windowed slices or use Skyline `<list-view>` / `<grid-view>` (or WebView `recycle-view`) for hundreds of items.
6. **Keep WXML trees shallow**: Keep total page nodes well under 1000 and WXML depth shallow (target `<= 12` per template, strictly `< 32`). Use `<block wx:if>` / `<block wx:for>` instead of unstyled wrapper `<view>` tags, and remove redundant single-child `<view>` wrappers inside `wx:for` loops. Use `wx_audit_project` to inspect `domNesting` metrics.

## Skyline Rendering & Worklets

Skyline replaces WebView with a native rendering engine for smoother scrolling and UI-thread animations, but has strict prerequisites and layout defaults.

### Required `app.json` Baseline (Migration-Safe)
```json
{
  "renderer": "skyline",
  "componentFramework": "glass-easel",
  "glassEaselWebview": true,
  "lazyCodeLoading": "requiredComponents",
  "rendererOptions": {
    "skyline": {
      "defaultDisplayBlock": true,
      "defaultContentBox": true,
      "tagNameStyleIsolation": "legacy"
    }
  }
}
```
- **Why `rendererOptions.skyline` matters**: Without `defaultDisplayBlock: true` and `defaultContentBox: true`, Skyline defaults `<view>` to flex-column layout and `border-box`, breaking CSS migrated from WebView. Enable per-page `"renderer": "skyline"` first for incremental rollout.
- **Scroll & list primitives**: Prefer `<scroll-view type="list">` with `<list-view>`, `<grid-view>`, and `<sticky-section>` over nested flex containers for long feeds.
- **UI-thread worklets**: Mark animation/gesture callbacks with `'worklet';` and drive transforms via `wx.worklet.shared(...)` + `this.applyAnimatedStyle(...)` so 60fps gestures never cross the JS-to-render bridge.

## Asset & `miniprogram_npm` Hygiene

- Replace local PNG/JPG banners (> 50–100 KB) with WebP/AVIF on CDN or CloudBase Storage.
- Configure `packOptions.ignore` in `project.config.json` to exclude test fixtures, markdown docs, and source maps from uploaded packages.
- Avoid shipping full icon fonts or heavy utility libraries (`lodash`, `moment`) into `miniprogram_npm`; prefer native ES methods, `dayjs`, or tree-shaken helpers.
