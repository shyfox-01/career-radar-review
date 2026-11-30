// One-at-a-time queues for read-modify-write work. Plain ESM with no imports, so it loads in
// the page as well as in the server.
//
// Tasks run one at a time, in call order. A task starts once the one before it settles; an
// error in one does not stop the next. Each call returns that task's own result or error.
// Not re-entrant: a task that awaits the same queue (or key) waits on itself forever.
export function createSerial() {
  let tail = Promise.resolve();
  function run(task) {
    const next = tail.then(() => task());
    tail = next.catch(() => {});
    return next;
  }
  // Settles once everything queued so far has run; never rejects.
  run.idle = () => tail;
  return run;
}

// Same, with one queue per key; keys run in parallel. A key's entry is removed once its
// queue is empty. `key` normalises the id (for example a path, case-folded on Windows).
export function createKeyedSerial({ key = (id) => id } = {}) {
  const tails = new Map();
  function run(id, task) {
    const k = key(id);
    const next = (tails.get(k) ?? Promise.resolve()).then(() => task());
    const tail = next.catch(() => {});
    tails.set(k, tail);
    void tail.then(() => {
      if (tails.get(k) === tail) tails.delete(k);
    });
    return next;
  }
  run.idle = (id) => tails.get(key(id)) ?? Promise.resolve();
  // Whether this key has work queued or running.
  run.has = (id) => tails.has(key(id));
  // Keys with work queued or running.
  run.size = () => tails.size;
  return run;
}
