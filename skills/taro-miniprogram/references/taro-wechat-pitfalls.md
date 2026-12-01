# Taro WeChat Mini Program Pitfalls

## 1. Template & DOM Differences
- **No arbitrary HTML elements**: Use `@tarojs/components` (`View`, `Text`, `Image`, `ScrollView`, `Button`, `Input`) rather than `div`/`span`/`img` unless HTML plugin mode is explicitly configured.
- **Event payload**: Mini Program native events carry values on `e.detail.value` (e.g., `Input`, `Picker`, `Switch`), whereas React web uses `e.target.value`.
- **Dynamic children inside `<Text>`**: Keep `<Text>` children simple strings/numbers; nested `<View>` inside `<Text>` behaves inconsistently in WXML.

## 2. Routing & Lifecycle
- **10-level page stack limit**: WeChat Mini Program caps `Taro.navigateTo` at 10 pages. Switch to `Taro.redirectTo` or `Taro.switchTab` for deep flows and tab roots.
- **TabBar navigation**: Pages declared in `app.config.ts` `tabBar.list` must be opened via `Taro.switchTab`, never `Taro.navigateTo`.
- **`useDidShow` vs `useEffect`**: `useEffect(..., [])` runs once on mount; `useDidShow` runs every time the page re-enters the foreground.

## 3. Styling & Assets
- **Unsupported CSS selectors**: Avoid complex descendant/sibling selectors (`*`, `~`, `:has()`) in WXSS; prefer flat BEM or CSS Modules class names.
- **Fixed positioning & safe area**: Use `env(safe-area-inset-bottom)` for bottom bars and watch for native `Input` / `Textarea` z-index layering quirks.
- **Compile-time `config` vs runtime `src`**: `defineAppConfig` and `definePageConfig` are statically analyzed at build time — never reference runtime variables or dynamic imports inside `*.config.ts`.
