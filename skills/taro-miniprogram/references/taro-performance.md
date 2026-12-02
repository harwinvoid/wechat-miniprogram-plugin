# Taro WeChat Performance Guide

## 1. Isolate Updates with `<CustomWrapper>`

In Taro 3/4, React/Vue state updates serialize virtual DOM diffs into `page.setData`. Place high-frequency state **inside** a child component wrapped by `<CustomWrapper>` so neither the parent page nor sibling subtrees re-render or serialize:

```tsx
import { useEffect, useState } from 'react';
import { CustomWrapper, View, Text } from '@tarojs/components';

function CountdownInner({ initialSeconds }: { initialSeconds: number }) {
  const [seconds, setSeconds] = useState(initialSeconds);

  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <View className='badge'>
      <Text>{seconds}s</Text>
    </View>
  );
}

export function CountdownBadge({ initialSeconds }: { initialSeconds: number }) {
  return (
    <CustomWrapper>
      <CountdownInner initialSeconds={initialSeconds} />
    </CustomWrapper>
  );
}
```

- **Selector scope pitfall**: `<CustomWrapper>` compiles to a native custom component boundary, so `Taro.createSelectorQuery().select('#id')` will miss nodes inside it. Scope queries with `.in(wrapperRef.current.ctx)` (React) or `.in(wrapperRef.value?.$el?.ctx)` (Vue 3) inside `useReady` + `Taro.nextTick`.

## 2. Long Lists & Large Payloads

- **React `VirtualList`**: Import from the subpath default export, wrap `item` in `React.memo`, and forward both `id` and `style` onto the root `<View>`:
  ```tsx
  import React from 'react';
  import { View } from '@tarojs/components';
  import VirtualList from '@tarojs/components-advanced/dist/components/virtual-list';

  const Row = React.memo(({ id, index, style, data }: any) => (
    <View id={id} style={style}>{data[index].title}</View>
  ));
  ```
- **Multi-column feeds**: Use `import { VirtualWaterfall } from '@tarojs/components-advanced'` (Taro >= 3.6.10).
- **Vue 3**: Register `VirtualList` / `VirtualWaterfall` in `src/app.ts` (`app.use(...)`) before using in templates.
- Never store huge raw API responses in React/Vue state if only a projection is rendered; strip unused fields before updating state.

## 3. JSX / WXML Nesting Depth & `baseLevel` (Default 16)

Because WeChat WXML `<template>` cannot recursively reference itself, Taro statically expands `base.wxml` up to `mini.baseLevel` layers (`tmpl_0_`..`tmpl_15_` by default):

- **The `baseLevel = 16` cliff**: Once rendered WXML exceeds `baseLevel` layers, Taro inserts a `<comp>` custom component (`comp.wxml`) to restart template depth from `tmpl_0_`. If this occurs inside a `.map()` list of $N$ items, it instantiates $N$ extra custom components and adds extra host nodes and `setData` path overhead.
- **Count UI-library slot wrappers**: UI primitives (`Card`, `Popup`, `Cell`, `Tabs`/`TabPane`, `InfiniteScroll`) add 1–4 hidden WXML layers around your JSX children.
- **High-ROI flattening patterns**:
  - Pass `className` / `contentClassName` directly to UI components (e.g., `<Card contentClassName="...">`, `<CellLayout className="...">`, `<Empty className="...">`) instead of wrapping children in an extra `<View>`.
  - Replace bare/key-only loop wrappers (`<View key={k}>`) with `<Fragment key={k}>` / `<>...</>`.
  - Use nav-only `<Tabs>` (render only the active pane outside `Tabs`) and `destroyPopupOnHide` on heavy modals so deep off-screen trees do not stay mounted.
  - Wrap independent deep or high-frequency subtrees in `<CustomWrapper>` to reset WXML template depth and isolate `setData` payloads.
- Run `wx_audit_project` to check `domNesting` metrics (`taroBaseLevel`, `maxSingleFileDepth`, `maxCumulativeDepth`, `maxLoopDepth`) and `PERF_DOM_DEEP_NESTING` / `PERF_LIST_ITEM_DEEP_NESTING` / `PERF_REDUNDANT_WRAPPER`.

## 4. Bundle Size & Taro 4 Compiler Optimization

- Build (`npm run build:weapp`) and call `wx_analyze_bundle({ projectPath })` so it scans the resolved `miniprogramRoot` (e.g., `dist/` or `dist/weapp`). Only pass `targetDir` when overriding a non-standard `outputRoot`.
- Keep **each package (main and every subpackage) <= 2 MB** and combined total **<= 20 MB**.
- Enable `"lazyCodeLoading": "requiredComponents"` and split secondary flows into `subPackages` + `preloadRule` in `src/app.config.*`.

### Taro 4 Webpack 5 vs Vite
- **Webpack 5 (`compiler: { type: 'webpack5', prebundle: { enable: true } }`)**:
  - Keep `imageUrlLoaderOption.limit <= 4096` so large images are not base64-inlined into WXSS, and keep `terser`/`csso` enabled for production builds.
  - Customize chunks or plugins via `mini.webpackChain` in `config/index.ts`:
    ```ts
    mini: {
      webpackChain(chain) {
        chain.optimization.splitChunks({
          chunks: 'all',
          maxInitialRequests: 6,
          cacheGroups: {
            vendors: {
              name: 'vendors',
              test: /[\\/]node_modules[\\/]/,
              priority: 10,
            },
          },
        });
      },
    }
    ```
- **Vite (`compiler: { type: 'vite' }`)**:
  - **`mini.webpackChain` and Webpack loader options are completely ignored under Vite.**
  - Extend builds using `compiler: { type: 'vite', vitePlugins: [...] }` or Taro plugins instead.
