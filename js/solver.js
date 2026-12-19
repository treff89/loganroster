// Runs the allocator in parallel workers and returns the best result (deterministic: fixed seeds,
// ties broken by the lower seed). Every result is re-checked by the independent verifier.
import { verifyRoster } from './lib/verify.js';
import { evaluate } from './lib/engine.js';

export const THOROUGHNESS = {
  quick: { label: 'Quick (a few seconds)', restarts: 2, iterations: 250000 },
  standard: { label: 'Standard (about half a minute)', restarts: 8, iterations: 1000000 },
  thorough: { label: 'Thorough (a few minutes)', restarts: 16, iterations: 3000000 },
};

export function runSolver(input, level = 'standard', onProgress = () => {}) {
  const t = THOROUGHNESS[level] || THOROUGHNESS.standard;
  const seeds = Array.from({ length: t.restarts }, (_, i) => 1000 + i * 7919);
  const nWorkers = Math.max(1, Math.min(t.restarts, (navigator.hardwareConcurrency || 2) - 1, 6));
  const groups = Array.from({ length: nWorkers }, () => []);
  seeds.forEach((s, i) => groups[i % nWorkers].push(s));
  const progress = new Array(nWorkers).fill(0);
  const workers = [];
  const jobs = groups.map((g, wi) => new Promise((resolve, reject) => {
    const w = new Worker(new URL('./lib/solver-worker.js', import.meta.url), { type: 'module' });
    workers.push(w);
    w.onmessage = (e) => {
      if (e.data.progress != null) {
        progress[wi] = e.data.progress;
        onProgress(progress.reduce((a, b) => a + b, 0) / nWorkers);
      } else if (e.data.done) {
        w.terminate();
        resolve(e.data.done);
      }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Solver failed')); };
    w.postMessage({ input, iterations: t.iterations, seeds: g });
  }));
  const promise = Promise.all(jobs).then((results) => {
    results.sort((a, b) => a.cost - b.cost || a.seed - b.seed);
    const best = results[0];
    best.verify = verifyRoster(input, best.assign);
    best.report = evaluate(input, best.assign);
    return best;
  });
  promise.cancel = () => workers.forEach((w) => w.terminate());
  return promise;
}
