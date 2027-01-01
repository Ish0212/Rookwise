// Run only against a disposable deployment. Each pair creates two rated users.
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { Chess } = require('../server/node_modules/chess.js');
const base = process.env.BASE_URL || 'http://127.0.0.1:3001';
const pairs = Number(process.env.PAIRS || 1);
const sockets = [];
const timings = [];

async function api(path, cookie, body) {
  const resp = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET', headers:{cookie,'content-type':'application/json'}, body:JSON.stringify(body)
  });
  const data = await resp.json();
  assert.equal(resp.status,200,path+' '+JSON.stringify(data));
  return { data, cookie:resp.headers.get('set-cookie')?.split(';')[0] };
}
async function join() {
  const username = 'smoke_' + randomBytes(5).toString('hex');
  const {cookie} = await api('auth/register','',{username,password:randomBytes(16).toString('hex')});
  const ws = new WebSocket(base.replace(/^http/,'ws') + '/ws',{headers:{cookie}});
  sockets.push(ws);
  await once(ws,'open');
  const start = performance.now();
  let sent = -1;
  ws.on('message', raw => {
    const {game,error} = JSON.parse(raw);
    if (error) throw Error(error);
    if (!game || game.Result || game.Players[game.Turn] !== username || sent === game.Revision) return;
    sent = game.Revision;
    if (sent===0) timings.push(performance.now()-start);
    const Move = ['f2f3','e7e5','g2g4','d8h4'][game.Ply];
    ws.send(JSON.stringify({Type:'move',ID:game.ID,Revision:game.Revision,Move}));
  });
  const done = new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(Error('match timeout')),25000);
    ws.on('message', raw => {
      const {game} = JSON.parse(raw);
      if (game?.Result) { clearTimeout(timer); resolve(game); }
    });
  });
  await api('matchmaking',cookie,{});
  const game = await done;
  assert.equal(game.Result,'0-1');
  assert.equal(game.Reason,'mate');
  const {data} = await api('games/'+game.ID,cookie);
  assert.equal(data.moves.length,4);
  assert.equal(data.moves[3].san,'Qh4#');
  const me = (await api('users/me',cookie)).data;
  // Equal first-game ratings and K=80 give each player a 40-point change.
  assert.equal(me.Played,1);
  assert.equal(me.Rating,game.Players[0]===username ? 1160 : 1240);
}
(async () => {
  const fen = new Chess().fen();
  const {data} = await api('move','',{fen});
  assert.ok(new Chess().moves({verbose:true}).some(m => m.lan === data.move));
  if (!process.env.SKIP_IMPORT) {
  const imported = await api('import','',{pgn:'[Event "Smoke"]\n\n1. e4 e5 *'});
  assert.equal(imported.data.games[0].moves.length,2);
  }
  const start = performance.now();
  await Promise.all(Array.from({length:2*pairs},() => join()));
  console.log({pairs,seconds:(performance.now()-start)/1000,queueToFirstMoveMs:timings});
  assert.ok((await api('leaderboard','')).data.length >= pairs*2);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>sockets.forEach(ws=>ws.close()));
