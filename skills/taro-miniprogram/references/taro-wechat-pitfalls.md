# Taro WeChat Mini Program Pitfalls

## 1. Template, React 18 & Vue 3 Differences
- **No arbitrary HTML elements**: Use `@tarojs/components` (`View`, `Text`, `Image`, `ScrollView`, `Button`, `Input`) rather than `div`/`span`/`img` unless the HTML plugin is explicitly configured.
- **Vue 3 vs React tags**: In Vue 3 SFC `<template>`, use lowercase tags (`<view>`, `<text>`, `<image>`) rather than React PascalCase (`<View>`, `<Text>`). Call `Taro.nextTick` after reactive updates before calling `Taro.createSelectorQuery()`.
- **React 18 limits in weapp**: Automatic batching and `useId` work in Taro 3.5+/4, but web-only React 18 features (`Suspense` SSR streaming, `createPortal` to arbitrary DOM nodes) are unsupported in Mini Programs.
- **Event payload**: Mini Program native events carry values on `e.detail.value` (e.g., `Input`, `Picker`, `Switch`), whereas React web uses `e.target.value`.
- **Dynamic children inside `<Text>`**: Keep `<Text>` children simple strings/numbers; nested `<View>` inside `<Text>` behaves inconsistently in WXML.

## 2. Routing, Lifecycle & Static Config Flags
- **10-level page stack limit**: WeChat Mini Program caps `Taro.navigateTo` at 10 pages. Switch to `Taro.redirectTo` or `Taro.switchTab` for deep flows and tab roots.
- **TabBar navigation**: Pages declared in `app.config.*` `tabBar.list` must be placed in the **main package** and opened via `Taro.switchTab`, never `Taro.navigateTo`.
- **`useDidShow` vs `useEffect`**: `useEffect(..., [])` runs once on mount; `useDidShow` runs every time the page re-enters the foreground.
- **Share hooks require static config**: Using `useShareAppMessage` or `useShareTimeline` requires `enableShareAppMessage: true` / `enableShareTimeline: true` in `*.config.ts` (`definePageConfig`); otherwise WeChat keeps the share menu disabled.
- **Compile-time `config` vs runtime `src`**: `defineAppConfig` and `definePageConfig` are statically analyzed at build time — never reference runtime variables or dynamic imports inside `*.config.ts`.

## 3. Styling, Selectors & Review Compliance
- **Unsupported CSS selectors**: Avoid complex descendant/sibling selectors (`*`, `~`, `:has()`) in WXSS; prefer flat BEM or CSS Modules class names.
- **`<CustomWrapper>` selector boundary**: `Taro.createSelectorQuery().select(...)` cannot pierce `<CustomWrapper>` unless scoped with `.in(wrapperCtx)` inside `useReady` + `Taro.nextTick`.
- **Fixed positioning & safe area**: Use `env(safe-area-inset-bottom)` for bottom bars and watch for native `Input` / `Textarea` z-index layering quirks.
- **WeChat review compliance**: Taro weapp outputs are subject to the exact same `requiredPrivateInfos`, Privacy Authorization (`wx.requirePrivacyAuthorize` / `agreePrivacyAuthorization`), and HTTPS/WSS rules as native Mini Programs — run `wx_audit_project` before release.

## 4. Dynamic Nodes, Template Swaps (`.nn`) & Keep-Alive `<ScrollView>`

- **`insertBefore` / `removeChild` full parent `cn` replacement**: In `@tarojs/runtime`, inserting a conditional sibling before an existing subtree (`{show && <Header />} <List />`) or removing any sibling (`{show && <Detail />}`) calls `parent.updateChildNodes()`, re-serializing the parent's entire `cn` array over `setData`. In WeChat WXML (`base.wxml`), this sends the full sibling subtree and can rebuild `<scroll-view>`, resetting `scrollTop` to `0`.
  - **Fix**: Give keep-alive and overlay/detail views **permanent fixed sibling slots** on their parent (`cn[0]` permanent list wrapper, `cn[1]` permanent detail container whose children mount/unmount *inside* `cn[1]`, never on the shared parent), and wrap the list in `React.memo` with stable callbacks.
- **Dynamic extra props trigger Taro `pure-view` ↔ `static-view` template swap (`.nn`)**: Taro compiles `<View>` into different WXML `<template>` variants (`pure-view`, `static-view`, `click-view`, `catch-view`) keyed by `item.nn`. Toggling extra attributes such as `aria-hidden={hidden ? true : undefined}` (or `catchMove`, `hoverClass`, event handlers) flips `isHasExtractProp(node)` and emits `setData({ '...nn': ... })`.
  - Because WeChat renders `<template is="{{xs.a(c, item.nn, l)}}" />`, changing `item.nn` **destroys the old template subtree and mounts a fresh one**, silently resetting `<scroll-view>` `scrollTop` to `0` and native component state even though React Fiber and Taro `sid` stayed identical.
  - **Fix**: On any `<View>` wrapping a keep-alive `<ScrollView>` or stateful native subtree, toggle **only `className` (or `style`)** — never toggle extra attributes between present and `undefined`. WeChat `base.wxml` does not bind `aria-hidden` on `<view>`, and `visibility: hidden` already excludes the subtree from display, pointer events, and accessibility.
- **Keep-alive `<ScrollView>` CSS & height parity**:
  - Never hide a keep-alive `<ScrollView>` with `display: none` (tears down the scroll box and resets `scrollTop` to `0`).
  - Use `position: absolute; inset: 0;` layers: `visibility: hidden; pointer-events: none;` on `cn[0]` when hidden, `display: none; pointer-events: none;` on empty `cn[1]` when idle, and `z-index: 1; display: flex; flex-direction: column;` on `cn[1]` when active.
  - If an external tab/header bar switches to `display: none` while detail is open, compensate the hidden `cn[0]` layer's `top` offset (omit `height: 100%`) so the hidden `<ScrollView>` keeps identical height and never clamps `scrollTop` at the bottom.
  ```tsx
  <View className='pane'>
    {/* Toggle only className — never dynamic aria-hidden or extra attrs */}
    <View className={entry ? 'layer layer--hidden' : 'layer'}>
      <MemoList onSelect={openDetail} />
    </View>
    <View className={entry ? 'layer layer--detail' : 'layer layer--idle'}>
      {entry && (
        <>
          <Toolbar onBack={closeDetail} />
          <View className='fill'>
            <MemoDetail key={entry.id} entry={entry} />
          </View>
        </>
      )}
    </View>
  </View>
  ```
- **Narrow shell subscriptions & WeChat DevTools verification**:
  - Never subscribe a root/shell component to a high-frequency array (e.g., logs/requests via `useSyncExternalStore`) just to derive a boolean flag; return a primitive boolean selector and wrap sibling panes in `React.memo` to prevent cascading `setData`.
  - Browser DOM adapters do not reproduce Taro `.cn` / `.nn` WXML teardown. Verify keep-alive in real WeChat DevTools (`miniprogram-automator`) by spying `page.setData` keys to confirm zero parent `.cn` replacement, zero wrapper `.nn` mutation, zero list subtree `setData`, and `scrollDrift <= 1` at both middle and bottom scroll positions.
