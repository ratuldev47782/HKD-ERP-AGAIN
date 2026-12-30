/**
 * backend/controllers/DevelopmentControllers/lock.js
 *
 * Runs all stock-changing requests one after another, so double clicks and two users
 * cannot work on the same quantities at once.
 * Works only with ONE backend process (no PM2 cluster mode, no second server).
 */
let queue = Promise.resolve();

const locked = (handler) => (req, res, next) => {
  const run = queue.then(() => handler(req, res, next));
  queue = run.catch(() => {});
  return run.catch(next);
};

module.exports = { locked };