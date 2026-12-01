# CloudBase Functions & Database Patterns

## 1. Standard Cloud Function Template

```js
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

exports.main = async (event, context) => {
  const { OPENID, APPID } = cloud.getWXContext();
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
- Use `db.runTransaction` when updating multiple documents atomically (e.g., deducting inventory and creating an order):

```js
const result = await db.runTransaction(async (transaction) => {
  const docRes = await transaction.collection('orders').doc(orderId).get();
  if (docRes.data.status !== 'pending') {
    await transaction.rollback('ORDER_ALREADY_PROCESSED');
  }
  await transaction.collection('orders').doc(orderId).update({
    data: { status: 'paid', paidAt: db.serverDate() },
  });
  return { ok: true };
});
```

## 3. Cursor Pagination (Avoid Deep `skip`)

Large `skip()` offsets degrade on growing collections. Prefer keyset pagination on an indexed field (`createdAt` or `_id`):

```js
const res = await db
  .collection('posts')
  .where({
    status: 'published',
    createdAt: lastCreatedAt ? _.lt(lastCreatedAt) : _.exists(true),
  })
  .orderBy('createdAt', 'desc')
  .limit(20)
  .get();
```
