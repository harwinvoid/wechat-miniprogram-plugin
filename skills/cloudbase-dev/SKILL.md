---
name: cloudbase-dev
description: >-
  Use when developing WeChat CloudBase (微信云开发) and CloudRun (微信云托管)
  features including wx.cloud initialization, cloud functions (wx-server-sdk),
  wx.cloud.callContainer, cloud.openapi, cloud database queries, transactions,
  cloud storage, and collection security rules.
---

# WeChat CloudBase (`wx.cloud`) & CloudRun Development

Use this skill for Mini Program backends powered by WeChat CloudBase (`cloudfunctionRoot` in `project.config.json`, `wx-server-sdk`, `wx.cloud`) or WeChat CloudRun (`wx.cloud.callContainer`).

## 1. Client Initialization & Environment Isolation

Initialize CloudBase once in `app.ts` / `app.js` (`onLaunch`) before calling any cloud API, mapping environments via `envVersion` so dev/trial builds never mutate production data:

```ts
if (wx.cloud) {
  const { envVersion } = wx.getAccountInfoSync().miniProgram; // 'develop' | 'trial' | 'release'
  const envMap: Record<string, string> = {
    develop: 'dev-env-id',
    trial: 'staging-env-id',
    release: 'prod-env-id',
  };
  wx.cloud.init({
    env: envMap[envVersion] || 'prod-env-id',
    traceUser: true,
  });
}
```

- **Server-only constant**: Never pass `cloud.DYNAMIC_CURRENT_ENV` to client-side `wx.cloud.init()` — it is valid **only** inside `wx-server-sdk` cloud functions and causes client initialization errors.
- Check `wx_detect_project` first to confirm `cloudfunctionRoot` (commonly `cloudfunctions/`) and `cloudbaseRoot` / `cloudbaserc.json`.

## 2. Scaffolding & Authoring Cloud Functions

Use `wx_scaffold_item` with `kind: "cloud-function"` to create a new function directory containing `index.js`, `package.json`, and `config.json`.

Mandatory security & reliability rules inside cloud functions:
1. **Derive identity from `cloud.getWXContext()`**: Always read `OPENID`, `APPID`, and `UNIONID` from `cloud.getWXContext()`. Never trust `event.openid` or `event.userId` supplied by the client.
2. **Guard HTTP and timer triggers**: `OPENID` is **empty** for HTTP-triggered and timer-triggered invocations — enforce explicit token/signature auth for HTTP endpoints rather than assuming `OPENID` exists.
3. **Reuse initialized `db`**: Call `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` and `cloud.database()` at module top level so warm containers reuse connections.
4. **Validate `event` inputs**: Check types, ranges, and ownership before mutating database records.
5. **Keep `config.json` permissions minimal**: Only declare `permissions.openapi` entries actually called by the function (e.g., `"security.msgSecCheck"`).

## 3. WeChat CloudRun (`wx.cloud.callContainer`)

For containerized microservices (Node/Go/Java/Python), invoke services over WeChat's internal gateway via `wx.cloud.callContainer({ config: { env }, path, method, header: { 'X-WX-SERVICE': 'service-name' }, data })`:
- Requires no ICP domain configuration; the gateway automatically injects trusted `x-wx-openid` / `x-wx-appid` headers into container requests.
- `callContainer` enforces a **15 s max timeout** (error `102002` often indicates cold start — configure minimum instances >= 1 for latency-sensitive production services).

See [Cloud Functions, Database & CloudRun Patterns](./references/cloud-functions-and-db.md) for transactions, cursor pagination, `_.command`, `cloud.openapi`, and `callContainer` snippets.

## 4. Database Security & Performance

- Never leave production collections on wide-open read/write (`"read": true, "write": true`). Enforce `doc._openid == auth.openid` or set `"write": false` and route mutations through validated cloud functions.
- Always paginate queries (`limit` + cursor `where` on an indexed field); client queries return at most 20 docs per call (100 in cloud functions).
- Create database indexes (including composite indexes) for frequent `where` + `orderBy` queries.
- See [CloudBase Best Practices](./references/cloud-best-practices.md) for security rules, env isolation, cold-start reduction, error codes (`-504002`, `-504003`, `-502005`, `102002`), and storage cleanup.
