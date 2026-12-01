# CloudBase Functions, Database & CloudRun Patterns

## 1. Standard Cloud Function Template

```js
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const _ = db.command;

exports.main = async (event) => {
  const { OPENID, APPID } = cloud.getWXContext();
  // Note: OPENID is empty for HTTP triggers and timer triggers; require explicit auth there.
  if (!OPENID) {
    return { code: 401, message: 'Unauthorized' };
  }

  const { action, payload } = event || {};
  switch (action) {
    case 'getProfile':
      return getProfile(OPENID);
    default:
      return { code: 400, message: `Unknown action: ${action}` };
  }
};
```

## 2. Atomic Updates & Transactions

- Use atomic operators (`_.inc(1)`, `_.push([...])`, `_.set(...)`) instead of read-modify-write for counters and arrays.
- Wrap `db.runTransaction` in `try/catch` (rollback rejects with the passed reason), use `throwOnNotFound: false`, and guard `docRes?.data`:

```js
try {
  const result = await db.runTransaction(async (transaction) => {
    const docRes = await transaction.collection('orders').doc(orderId).get();
    if (!docRes?.data || docRes.data.status !== 'pending') {
      await transaction.rollback('ORDER_ALREADY_PROCESSED');
      return;
    }
    await transaction.collection('orders').doc(orderId).update({
      data: { status: 'paid', paidAt: db.serverDate() },
    });
    return { ok: true };
  });
  return { code: 0, data: result };
} catch (err) {
  return { code: 409, reason: err };
}
```

## 3. Cursor Pagination (Avoid Deep `skip`)

Large `skip()` offsets degrade on growing collections. Create a **composite index `(status, createdAt)`** in CloudBase Console and paginate via keyset cursor (omit `createdAt` on page 1; add `_id` tie-breaking if timestamps can collide):

```js
const query = { status: 'published' };
if (lastCreatedAt) {
  query.createdAt = _.lt(lastCreatedAt);
}

const res = await db
  .collection('posts')
  .where(query)
  .orderBy('createdAt', 'desc')
  .limit(20)
  .get();
```

## 4. `cloud.openapi` Pattern (UGC Moderation Example)

Declare the exact permission in the function's `config.json`:
```json
{
  "permissions": {
    "openapi": ["security.msgSecCheck"]
  }
}
```

Invoke `msgSecCheck` v2 using the trusted `OPENID` from `cloud.getWXContext()`:
```js
const checkRes = await cloud.openapi.security.msgSecCheck({
  openid: OPENID,
  scene: 2, // 1: profile, 2: comment, 3: forum, 4: social log
  version: 2,
  content: text,
});
if (checkRes.result?.suggest !== 'pass') {
  return { code: 422, message: 'Content rejected by moderation' };
}
```

## 5. WeChat CloudRun (`wx.cloud.callContainer`)

Client Mini Program call (no ICP server domain needed; requires base library >= 2.23.0):
```ts
const res = await wx.cloud.callContainer({
  config: { env: 'prod-env-id' },
  path: '/api/orders',
  method: 'POST',
  header: {
    'X-WX-SERVICE': 'order-service',
    'content-type': 'application/json',
  },
  data: { itemId },
});
```

On the container backend, derive caller identity strictly from the gateway-injected `req.headers['x-wx-openid']` (never from client JSON body fields).
