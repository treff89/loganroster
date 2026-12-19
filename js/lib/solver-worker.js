// Web worker: runs restarts of the allocator off the main thread.
import { solve } from './engine.js';

self.onmessage = (e) => {
  const { input, iterations, seeds } = e.data;
  let best = null;
  seeds.forEach((seed, k) => {
    const res = solve(input, {
      restarts: 1, iterations, seed,
      onProgress: (f) => self.postMessage({ progress: (k + f) / seeds.length }),
    });
    if (!best || res.cost < best.cost - 1e-9 || (Math.abs(res.cost - best.cost) <= 1e-9 && seed < best.seed)) best = { ...res, seed };
  });
  self.postMessage({ done: best });
};
