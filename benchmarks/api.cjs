const { performance } = require('node:perf_hooks');
const base = process.env.BASE_URL || 'http://127.0.0.1:3001';
const total = Number(process.env.REQUESTS || 80);
const concurrency = Number(process.env.CLIENTS || 4);
const endpoint = process.argv[2] || '/api/leaderboard';
const times = [];
let failures = 0;
async function worker(offset) {
  for (let i = offset; i < total; i += concurrency) {
    const start = performance.now();
    const result = await fetch(base + endpoint, endpoint === '/api/move' ? {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',rating:800})
    } : {});
    await result.text();
    if (!result.ok) failures++;
    else times.push(performance.now() - start);
  }
}
const start = performance.now();
Promise.all(Array.from({length: concurrency}, (_,i) => worker(i))).then(() => {
  times.sort((a,b) => a-b);
  const percentile = p => times[Math.ceil(times.length*p)-1];
  console.log({endpoint,total,concurrency,failures,successPerSec:times.length*1000/(performance.now()-start),
    p50ms:percentile(.5),p95ms:percentile(.95),p99ms:percentile(.99)});
  if (failures) process.exitCode = 1;
});
