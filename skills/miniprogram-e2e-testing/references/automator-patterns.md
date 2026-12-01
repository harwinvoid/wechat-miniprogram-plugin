# `miniprogram-automator` E2E Patterns

## 1. Minimal Repeatable Smoke Test (`e2e/smoke.mjs`)

```js
import automator from 'miniprogram-automator';
import assert from 'node:assert/strict';

const projectPath = process.env.WX_PROJECT_PATH || process.cwd();
const cliPath =
  process.env.WECHAT_DEVTOOLS_CLI ||
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli';

let miniProgram;
try {
  miniProgram = process.env.WX_WS_ENDPOINT
    ? await automator.connect({ wsEndpoint: process.env.WX_WS_ENDPOINT })
    : await automator.launch({ cliPath, projectPath, timeout: 60000 });

  const page = await miniProgram.currentPage();
  assert.ok(page, 'Expected an active initial page');

  await page.waitFor(500);
  const titleEl = await page.$('.page-title');
  if (titleEl) {
    const text = await titleEl.text();
    assert.ok(text.length > 0, 'Page title should be non-empty');
  }

  await miniProgram.screenshot({ path: '/tmp/miniprogram-smoke.png' });
  console.log('E2E smoke passed on route:', page.path);
} finally {
  if (miniProgram) {
    await miniProgram.close();
  }
}
```

## 2. Useful Assertions & Helpers

- **Wait for async render**: `await page.waitFor(async () => (await page.$$('.list-item')).length > 0)`
- **Tap & assert navigation**:
  ```js
  const btn = await page.$('#submit-btn');
  await btn.tap();
  await page.waitFor(300);
  const nextPage = await miniProgram.currentPage();
  assert.equal(nextPage.path, 'pages/result/result');
  ```
- **Mock `wx.request` cleanly**:
  ```js
  await miniProgram.mockWxMethod('request', (options) => {
    if (options.url.includes('/api/orders')) {
      return { statusCode: 200, data: { items: [{ id: '1', name: 'Sample' }] } };
    }
    return new Promise(() => {});
  });
  ```
- **Call page method / inspect data**:
  ```js
  const state = await page.data();
  assert.equal(state.submitted, true);
  ```

## 3. Common Failure Modes
- **Connection timeout on port 9420**: Service Port disabled in DevTools Security Settings, or DevTools is not signed in.
- **`miniprogram-automator` not found**: Install in devDependencies (`npm i -D miniprogram-automator`) in the target project before running the E2E script.
- **Taro projects**: Pass the directory containing `project.config.json` (project root), and ensure `npm run build:weapp` has produced `dist/` first.
