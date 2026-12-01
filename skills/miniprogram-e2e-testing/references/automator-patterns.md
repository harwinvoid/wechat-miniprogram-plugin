# `miniprogram-automator` E2E Patterns

## 1. Minimal Repeatable Smoke Test (`e2e/smoke.mjs`)

> **ESM note**: Use the `.mjs` extension (or `"type": "module"` in `package.json`) so `import` and top-level `await` work in CommonJS Mini Program projects.

```js
import automator from 'miniprogram-automator';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveCliPath() {
  const candidates = [
    process.env.WECHAT_DEVTOOLS_CLI,
    ...(process.platform === 'win32'
      ? [
          path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Tencent', '微信web开发者工具', 'cli.bat'),
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tencent', '微信web开发者工具', 'cli.bat'),
        ]
      : [
          '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
          path.join(os.homedir(), 'Applications/wechatwebdevtools.app/Contents/MacOS/cli'),
        ]),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

const projectPath = process.env.WX_PROJECT_PATH || process.cwd();
const wsEndpoint = process.env.WX_WS_ENDPOINT;
const screenshotPath = path.join(os.tmpdir(), 'miniprogram-smoke.png');

let miniProgram;
try {
  miniProgram = wsEndpoint
    ? await automator.connect({ wsEndpoint })
    : await automator.launch({ cliPath: resolveCliPath(), projectPath, timeout: 60000 });

  const page = await miniProgram.currentPage();
  assert.ok(page, 'Expected an active initial page');

  await page.waitFor('.page-title');
  const titleEl = await page.$('.page-title');
  assert.ok(titleEl, 'Expected .page-title element');
  assert.ok((await titleEl.text()).trim().length > 0, 'Page title should be non-empty');

  await miniProgram.screenshot({ path: screenshotPath });
  console.log('E2E smoke passed on route:', page.path, 'screenshot:', screenshotPath);
} finally {
  if (miniProgram) {
    if (wsEndpoint) {
      // Keeps the existing DevTools window and automation port alive
      miniProgram.disconnect();
    } else {
      await miniProgram.close();
    }
  }
}
```

## 2. Useful Assertions & Helpers

- **Wait for async render (avoid fixed sleeps)**:
  ```js
  await page.waitFor(async () => (await page.$$('.list-item')).length > 0);
  ```
- **Tap & assert navigation**:
  ```js
  const btn = await page.$('#submit-btn');
  await btn.tap();
  await page.waitFor(async () => (await miniProgram.currentPage())?.path === 'pages/result/result');
  const nextPage = await miniProgram.currentPage();
  assert.equal(nextPage.path, 'pages/result/result');
  ```
- **Mock `wx.request` safely (pass through unmocked calls + restore)**:
  > **Serialization rule**: The mock function is serialized into the Mini Program runtime and **cannot capture outer JS closure variables**. Pass dynamic fixtures via trailing arguments (`mockWxMethod('request', fn, fixture)`), and always use a regular `function` (never an arrow function) so `this.origin` stays bound.
  ```js
  const mockItems = [{ id: '1', name: 'Sample' }];
  await miniProgram.mockWxMethod(
    'request',
    function (options, items) {
      if (options.url && options.url.includes('/api/orders')) {
        const res = {
          statusCode: 200,
          header: {},
          cookies: [],
          data: { items },
        };
        options.success?.(res);
        options.complete?.(res);
        return;
      }
      // Always delegate unmocked requests instead of hanging
      return this.origin(options);
    },
    mockItems
  );

  try {
    // ... run assertions ...
  } finally {
    await miniProgram.restoreWxMethod('request');
  }
  ```
- **Inspect page data / call page method**:
  ```js
  const state = await page.data();
  assert.equal(state.submitted, true);
  ```

## 3. Common Failure Modes
- **Connection timeout on port 9420**: Service Port disabled in DevTools Security Settings, DevTools not signed in, or a previous script called `miniProgram.close()` instead of `miniProgram.disconnect()`.
- **`miniprogram-automator` not found**: Install in devDependencies (`npm i -D miniprogram-automator`) in the target project before running the E2E script.
- **Taro projects**: Pass the directory containing `project.config.json` (project root), and run `npm run build:weapp` first so `miniprogramRoot` (e.g., `dist/` or `dist/weapp`) is populated.
