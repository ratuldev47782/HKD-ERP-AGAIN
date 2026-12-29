/**
 * backend/controllers/McControllers/stockTx.js
 *
 * Every change of bulk stock or bulk PO runs:
 *   1. one at a time (queue inside this Node process), and
 *   2. inside a MongoDB transaction (all writes are saved, or none).
 * A transaction needs a replica set (MongoDB Atlas is one). On a standalone MongoDB
 * only the queue is used and a warning is printed.
 */
const { AsyncLocalStorage } = require('async_hooks');
const mongoose = require('mongoose');

// Mongoose >= 8.4: every query / save inside connection.transaction() uses its session.
mongoose.set('transactionAsyncLocalStorage', true);

const inside = new AsyncLocalStorage();
let queue = Promise.resolve();

async function inTransaction(work) {
  let result;
  try {
    await mongoose.connection.transaction(async () => {
      result = await work();
    });
  } catch (error) {
    if (error.code !== 20 || !/replica set/i.test(error.message)) throw error;
    console.warn('[stockTx] MongoDB is not a replica set: running WITHOUT a transaction.');
    result = await work();
  }
  return result;
}

function locked(work) {
  if (inside.getStore()) return work(); // already locked by the caller
  const run = queue.then(() => inside.run(true, () => inTransaction(work)));
  queue = run.catch(() => {});
  return run;
}

/** Wraps an Express handler. The response is sent only after the data is committed. */
const atomic = (handler) => async (req, res, next) => {
  try {
    const reply = await locked(async () => {
      const out = {
        code: 200,
        body: undefined,
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; },
      };
      let failure = null;
      await handler(req, out, (error) => { failure = error; });
      if (failure) throw failure; // aborts the transaction
      return out;
    });
    res.status(reply.code).json(reply.body);
  } catch (error) {
    next(error);
  }
};

module.exports = { locked, atomic };