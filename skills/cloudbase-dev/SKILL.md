---
name: cloudbase-dev
description: >-
  Use when developing WeChat CloudBase (微信云开发) features including wx.cloud
  initialization, cloud functions (wx-server-sdk), cloud database queries,
  transactions, cloud storage, and collection security rules.
---

# WeChat CloudBase (`wx.cloud`) Development

Use this skill for Mini Program backends powered by WeChat CloudBase (`cloudfunctionRoot` in `project.config.json`, `wx-server-sdk`, `wx.cloud`).

## 1. Client Initialization

Initialize CloudBase once in `app.ts` / `app.js` (`onLaunch`) before calling any cloud API:

```ts
if (wx.cloud) {
  wx.cloud.init({
    env: 'your-env-id', // Keep explicit env ID in production rather than relying on default
    traceUser: true,
  });
}
```

Check `wx_detect_project` first to confirm `cloudfunctionRoot` (commonly `cloudfunctions/`).

## 2. Scaffolding & Authoring Cloud Functions

Use `wx_scaffold_item` with `kind: "cloud-function"` to create a new function directory containing `index.js`, `package.json`, and `config.json`.

Mandatory security & reliability rules inside cloud functions:
1. **Derive identity from `cloud.getWXContext()`**: Always read `OPENID`, `APPID`, and `UNIONID` from `cloud.getWXContext()`. Never trust `event.openid` or `event.userId` supplied by the client.
2. **Reuse initialized `db`**: Call `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` at module top level so warm containers reuse connections.
3. **Validate `event` inputs**: Check types, ranges, and ownership before mutating database records.
4. **Keep `config.json` permissions minimal**: Only declare `permissions.openapi` entries actually called by the function.

See [Cloud Functions & Database Patterns](./references/cloud-functions-and-db.md) for pagination, transactions, `_.command`, and `openapi` patterns.

## 3. Database Security & Performance

- Never leave production collections on wide-open read/write (`"read": true, "write": true`). Enforce `doc._openid == auth.openid` or route sensitive writes through cloud functions.
- Always paginate queries (`skip`/`limit` or cursor-based `where({ _id: _.gt(lastId) })`); client queries return at most 20 docs per call (100 in cloud functions).
- Create database indexes for frequent `where` + `orderBy` fields.
- See [CloudBase Best Practices](./references/cloud-best-practices.md) for cold-start reduction, error codes, and storage cleanup.
