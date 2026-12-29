const { Chess } = require('../server/node_modules/chess.js');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
let state = 471;
const board = new Chess();
for (let i = 0; i < 150; i++) {
  if (board.isGameOver()) board.reset();
  const moves = board.moves({verbose:true});
  const native = execFileSync(process.argv[2] || './build/chess-cli', ['legal',board.fen()], {encoding:'utf8'}).trim().split(/\r?\n/);
  const canonical = s => s.split(' ').filter((_,n)=>n!==5).join(' ');
  assert.deepEqual(native.map(canonical).sort(),moves.map(m=>canonical(m.lan+' '+m.san+' '+m.after)).sort(),board.fen());
  state = (Math.imul(state,1664525)+1013904223)>>>0;
  board.move(moves[state % moves.length]);
}
console.log('150 legal move sets, SAN and resulting positions matched chess.js.');
