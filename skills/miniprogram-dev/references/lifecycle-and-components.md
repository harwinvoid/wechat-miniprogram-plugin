# Lifecycle & Custom Component Patterns

## Page vs Component Lifecycle

### Page (`Page({})`)
- `onLoad(options)`: Runs once per page instance; parse route `options`, initialize async fetches, and register event-channel listeners (`this.getOpenerEventChannel()`).
- `onShow()`: Runs every time the page becomes visible (including back navigation); refresh volatile state, never re-register duplicate timers without cleanup.
- `onReady()`: Initial render complete; safe to query nodes via `wx.createSelectorQuery().in(this)`.
- `onHide()` / `onUnload()`: Cancel timers, close page-scoped socket/location listeners, and abort pending tasks.

### Custom Component (`Component({})`)
- `lifetimes.created`: Component instance created; **do not call `setData` here**.
- `lifetimes.attached`: Component enters page node tree; safe to read `this.properties` and run initial `setData`.
- `lifetimes.detached`: Component removed; clean up timers, observers, and external subscriptions.
- `pageLifetimes.show` / `hide` / `resize`: React to host page visibility or viewport changes without polluting page code.

## `Component` Design Best Practices

```ts
Component({
  options: {
    multipleSlots: true,
    styleIsolation: 'isolated',
    pureDataPattern: /^_/,
  },
  properties: {
    title: { type: String, value: '' },
    active: { type: Boolean, value: false },
  },
  data: {
    _internalTimer: 0,
    expanded: false,
  },
  observers: {
    'active'(val: boolean) {
      if (val) this.setData({ expanded: true });
    },
  },
  lifetimes: {
    detached() {
      if (this.data._internalTimer) clearTimeout(this.data._internalTimer);
    },
  },
  methods: {
    onToggle() {
      const next = !this.data.expanded;
      this.setData({ expanded: next });
      this.triggerEvent('change', { expanded: next });
    },
  },
});
```

- **`pureDataPattern: /^_/`**: Prefix non-rendered internal state with `_` so it is excluded from WXML data serialization.
- **`triggerEvent`**: Emit semantic events (`change`, `submit`, `close`) rather than mutating parent data directly.
- **Event Channel**: Use `wx.navigateTo({ url, success(res) { res.eventChannel.emit(...) } })` instead of passing large payloads in URL query strings.
