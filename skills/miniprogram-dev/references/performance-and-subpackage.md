# Performance & Subpackage Optimization

## Package Size Limits & Splitting

- **Main package cap**: 2 MB (2,097,152 bytes)
- **Total package cap**: 20 MB (20,971,520 bytes)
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
- Use **async subpackage components** (`componentPlaceholder` + `resolveWeak` / `require.async`) when the main package needs a heavy chart/editor component from a subpackage.

## `setData` Optimization

1. **Minimize payload & frequency**: Keep each `setData` payload compact and avoid sending unchanged arrays/objects.
2. **Use path updates**:
   ```ts
   this.setData({ [`items[${index}].selected`]: true });
   ```
3. **Avoid `setData` in loops**: Build a single patch object or batch updates before calling `setData` once.
4. **Never drive scroll animations with `setData` in `onPageScroll`**: Use `IntersectionObserver` for visibility/sticky triggers, or WXS (`<wxs>`) / Skyline worklets for frame-accurate gesture/scroll UI.
5. **Virtualize long lists**: Render windowed slices or use `recycle-view` / Skyline `list-view` for hundreds of items.

## Asset & `miniprogram_npm` Hygiene

- Replace local PNG/JPG banners (> 50–100 KB) with WebP/AVIF on CDN or CloudBase Storage.
- Avoid shipping full icon fonts or heavy utility libraries (`lodash`, `moment`) into `miniprogram_npm`; prefer native ES methods, `dayjs`, or tree-shaken helpers.
