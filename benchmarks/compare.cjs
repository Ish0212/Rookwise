const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { Chess } = require('../server/node_modules/chess.js');
const { searchPosition } = require('../server/custom-engine.js');
const cli = process.argv[2] || './build/chess-cli';
const fixtures = [new Chess().fen(), 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1'];
for (const fen of fixtures) {
  for (const [name, search] of [
    ['JS', () => searchPosition(fen, { rating: 800, seed: 7 }).move],
    ['C++ including process startup', () => execFileSync(cli, ['search', fen], { encoding: 'utf8' }).trim()]
  ]) {
    const legal = new Chess(fen).moves({verbose:true}).map(m => m.lan);
    const times = [];
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      const move = search();
      times.push(performance.now() - start);
      if (!legal.includes(move)) throw new Error('Illegal move ' + move);
    }
    console.log(name, fen, 'upper median ms', times.sort((a,b) => a-b)[5].toFixed(2));
  }
}
