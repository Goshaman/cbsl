// Loads the Rust scramble engine (core/, built to solvecore.wasm by tool/build_web.sh) and offers it to Dart as
// `self.solvecore` (see lib/features/scramble/solve_core_web.dart). The same file runs as the worker that makes
// scrambles, so a slow table build never blocks the timer.
'use strict';

async function loadSolvecore() {
  let core;
  const bytes = (ptr, len) => new Uint8Array(core.memory.buffer, ptr, len);
  const env = { solvecore_random: (ptr, len) => crypto.getRandomValues(bytes(ptr, len)) };
  const response = await fetch('solvecore.wasm');
  if (!response.ok) throw new Error(`solvecore.wasm: HTTP ${response.status}`);
  core = (await WebAssembly.instantiate(await response.arrayBuffer(), { env })).instance.exports;

  const give = (text) => {
    const utf8 = new TextEncoder().encode(text.replaceAll('\0', ''));
    const ptr = core.solvecore_alloc(utf8.length);
    bytes(ptr, utf8.length).set(utf8);
    return ptr;
  };
  const take = (ptr) => {
    const all = new Uint8Array(core.memory.buffer);
    const text = new TextDecoder().decode(all.slice(ptr, all.indexOf(0, ptr)));
    core.solvecore_free(ptr);
    return text;
  };
  const withStrings = (strings, call) => {
    const ptrs = strings.map(give);
    const result = call(...ptrs);
    ptrs.forEach((p) => core.solvecore_free(p));
    return result;
  };
  return {
    version: () => take(core.solvecore_version()),
    scramble: (event, count, seed = 0) =>
      take(withStrings([event], (e) => core.solvecore_scramble(e, count, BigInt(seed)))),
    warm: (event) => withStrings([event], (e) => core.solvecore_warm(e)),
    fmcCheck: (scramble, solution) =>
      take(withStrings([scramble, solution], (a, b) => core.solvecore_fmc_check(a, b))),
    net: (n, scramble) => take(withStrings([scramble], (s) => core.solvecore_net(n, s))),
  };
}

if (typeof document === 'undefined') {
  const ready = loadSolvecore();
  self.onmessage = async ({ data: { id, method, args } }) => {
    try {
      self.postMessage({ id, result: (await ready)[method](...args) });
    } catch (e) {
      self.postMessage({ id, error: String(e) });
    }
  };
} else {
  self.solvecoreReady = loadSolvecore().then((engine) => {
    const worker = new Worker('solvecore.js');
    const waiting = new Map();
    let lastId = 0;
    worker.onmessage = ({ data: { id, result, error } }) => {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      error === undefined ? resolve(result) : reject(new Error(error));
    };
    worker.onerror = (e) => {
      waiting.forEach(({ reject }) => reject(new Error(e.message)));
      waiting.clear();
    };
    engine.inWorker = (method, event, count) =>
      new Promise((resolve, reject) => {
        waiting.set(++lastId, { resolve, reject });
        worker.postMessage({ id: lastId, method, args: [event, count] });
      });
    self.solvecore = engine;
  });
  self.solvecoreReady.catch((e) => console.error('solvecore: could not load', e));
}
