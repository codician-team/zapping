// Proving without freezing the page: prove(), in a Web Worker of its own.
//
//   import { proveInWorker, closeWorker } from "zapping/browser";
//   const { code, proof } = await proveInWorker({ list, identity: me, scope, message });
//   closeWorker();   // gives back about 180 MB; the next proof starts a new one
//
// Only proving is here. verify() takes a few milliseconds and stays
// synchronous in "zapping": an asynchronous one would answer with a promise,
// and `if (verify(...))` would be true for every proof if somebody forgot to
// write `await`.

let worker = null, ready = false, count = 0;
const jobs = new Map(); // id -> { input, resolve, reject }, in order

const errors = { TypeError, RangeError };
const revive = ({ name, message }) => new (errors[name] ?? Error)(message);

// Ends the worker and fails whatever is still waiting for it.
function stop(reason) {
  if (worker) worker.terminate();
  worker = null; ready = false;
  const waiting = [...jobs.values()];
  jobs.clear();
  for (const job of waiting) job.reject(reason);
}

function send(id) {
  const job = jobs.get(id);
  try { worker.postMessage({ id, input: job.input }); }
  catch (e) { jobs.delete(id); job.reject(e); } // something that cannot be copied to a worker
}

function start() {
  const mine = new Worker(new URL("./prove-worker.js", import.meta.url), { type: "module" });
  worker = mine;
  // Events of a worker that was closed in the meantime are not ours any more.
  mine.onmessage = ({ data }) => {
    if (mine !== worker) return;
    if (data.ready) { ready = true; for (const id of [...jobs.keys()]) send(id); return; }
    if (data.failed) { stop(revive(data.failed)); return; }
    const job = jobs.get(data.id);
    if (!job) return;
    jobs.delete(data.id);
    if (data.error) job.reject(revive(data.error)); else job.resolve(data.result);
  };
  mine.onerror = (e) => {
    if (mine === worker) stop(new Error("The proving worker failed" + (e && e.message ? ": " + e.message : " to start.")));
  };
  mine.onmessageerror = () => { if (mine === worker) stop(new Error("The proving worker sent something unreadable.")); };
}

// prove(), as a promise. One worker serves all calls, in order.
export function proveInWorker(input) {
  return new Promise((resolve, reject) => {
    const { list, identity, scope, message } = input, id = ++count;
    // Copied now: the caller may add to the list while the worker is starting.
    const copy = { list: Array.isArray(list) ? Array.from(list) : list, identity: { secret: identity?.secret }, scope, message };
    jobs.set(id, { input: copy, resolve, reject });
    try {
      if (!worker) start();
      else if (ready) send(id);
    } catch (e) { jobs.delete(id); throw e; }
  });
}

// Ends the worker, if there is one, and frees its memory. Proofs still under
// way are rejected.
export function closeWorker() {
  stop(new Error("The proving worker was closed."));
}
