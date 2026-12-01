# Taro WeChat Performance Guide

## 1. Isolate Updates with `<CustomWrapper>`
In Taro 3/4, a React/Vue state update serializes virtual DOM diffs into `page.setData`. Wrapping fast-changing widgets in `<CustomWrapper>` isolates their `setData` path to a dedicated custom component:

```tsx
import { CustomWrapper, View, Text } from '@tarojs/components';

export function CountdownBadge({ seconds }: { seconds: number }) {
  return (
    <CustomWrapper>
      <View className='badge'>
        <Text>{seconds}s</Text>
      </View>
    </CustomWrapper>
  );
}
```

## 2. Long Lists & Large Payloads
- Use `@tarojs/components-advanced` `VirtualList` (or `VirtualWaterfall`) for feeds > 50 items.
- Never store huge raw API responses in React/Vue state if only a projection is rendered; strip unused fields before `setState`.
- Pass primitive IDs or stable callbacks to memoized list rows (`React.memo`).

## 3. Bundle Size Optimization (`dist/`)
- Always measure `dist/` via `wx_analyze_bundle` (`targetDir: "dist"`).
- Enable `"lazyCodeLoading": "requiredComponents"` in `src/app.config.ts`.
- Split secondary pages into `subPackages` in `src/app.config.ts` and configure `preloadRule`.
- Keep `base64` inline asset threshold small (`imageUrlLoaderOption.limit` <= 4096) in `config/index.*` so large icons do not bloat compiled WXSS.
- Enable `terser` / `csso` production minification when building release bundles (`taro build --type weapp`).
