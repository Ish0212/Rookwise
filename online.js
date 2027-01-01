import { Chess } from '/vendor/chess.js';
import { pieceSvg, sound } from './app.js';
import { selectTrainingAccount, trainingPuzzles, restorePuzzles } from './training.js';

const $ = id => document.getElementById(id);
const dialog = $('online');
$('open-online').hidden = false;
let user, socket, game, position, selected, promotion, skew = 0, queued = false, queueTimer;
let pending = false;
const notice = text => { $('online-status').textContent = text; };
const connected = () => socket?.readyState === WebSocket.OPEN;
async function api(path, method = 'GET', body) {
  const response = await fetch('/api/' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(user ? {'X-Rookwise-User': user.Name} : {}) }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed'), {status: response.status});
  return data;
}
function action(id, fn) {
  $(id).onclick = async () => {
    $(id).disabled = true;
    try { await fn(); } catch (error) { notice(error.message); }
    finally { $(id).disabled = false; }
  };
}
function account() {
  selectTrainingAccount(user?.Name || '');
  if (user && !user.Active && 'QueueRemaining' in user) queueState(user.QueueRemaining > 0, user.QueueRemaining);
  $('online-login').hidden = !!user;
  $('online-account').hidden = !user;
  $('online-name').textContent = user ? user.Name + ' · ' + user.Rating + ' Elo' : '';
  if (!user) $('live').hidden = true;
}
function queueState(value, remaining = 120000) {
  queued = value;
  clearTimeout(queueTimer);
  $('queue').textContent = queued ? 'Cancel search' : 'Find rated game';
  $('open-online').textContent = queued ? 'Searching…' : game && !game.Result ? 'Live game' : 'Play online';
  if (queued) queueTimer = setTimeout(() => {
    queueState(false);
    notice('Search expired. Join again to keep looking.');
  }, remaining);
}
function connect() {
  if (!user || socket?.readyState <= 1) return;
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  socket = ws;
  ws.onopen = () => notice(queued ? 'Searching for a player…' : 'Connected');
  ws.onclose = () => {
    if (socket !== ws || !user) return;
    pending = false;
    notice('Disconnected. Reconnecting… Clocks keep running.');
    async function retry() {
      if (socket !== ws || !user) return;
      try {
        const profile = await api('users/me');
        if (socket !== ws || !user) return;
        if (user.Name !== profile.Name) { location.reload(); return; }
        user = profile;
        account();
        connect();
      } catch (error) {
        if (socket !== ws) return;
        if (error.status === 409) { location.reload(); return; }
        if (error.status === 401) {
          socket = game = user = null;
          queueState(false);
          $('online-list').replaceChildren();
          $('queue').hidden = $('logout').hidden = false;
          account();
          notice('Session expired. Sign in to resume.');
        } else setTimeout(retry, 4000);
      }
    }
    setTimeout(retry, 1800);
  };
  ws.onmessage = async event => {
    if (socket !== ws) return;
    const data = JSON.parse(event.data);
    if (data.error) notice(data.error);
    if (!data.game) return;
    const samePosition = game?.ID === data.game.ID && game.Ply === data.game.Ply && !data.game.Result;
    const previous = game?.ID === data.game.ID ? game : null;
    game = data.game;
    // Only events seen live make a sound; rejoining a game in progress stays silent.
    if (!previous && !game.Result && !game.Ply) sound('GameStart');
    else if (previous && !previous.Result) {
      const san = game.Ply > (previous.Ply || 0) ? game.Moves?.at(-1) || '' : null;
      if (san?.endsWith('#')) sound('Checkmate');
      else if (game.Result) sound('GameEnd');
      else if (san !== null) sound(san.endsWith('+') ? 'Check' : san.includes('=') ? 'Promotion' : san.startsWith('O-O') ? 'Castling' : san.includes('x') ? 'Capture' : 'Move');
    }
    skew = data.now - Date.now();
    position = new Chess(game.FEN);
    if (!samePosition) selected = promotion = null;
    pending = false;
    if (!game.Result) {
      queueState(false);
      if (!dialog.open) dialog.showModal();
    } else {
      if (!queued) queueState(false);
      api('users/me').then(profile => { if (user?.Name === profile.Name) { user = profile; account(); } }).catch(() => {});
    }
    draw();
  };
}
setInterval(() => { if (connected()) socket.send(JSON.stringify({ Type: 'ping' })); }, 15000);
function send(Type, Move) {
  if (!connected() || pending || !game || game.Result) return;
  pending = true;
  socket.send(JSON.stringify({ ID: game.ID, Revision: game.Revision, Type, Move }));
}
function choose(square) {
  if (!connected() || pending || game.Result || game.Players[game.Turn] !== user.Name) return;
  const moves = selected ? position.moves({ square: selected, verbose: true }).filter(m => m.to === square) : [];
  if (moves.length > 1) {
    promotion = selected + square;
  } else if (moves.length) {
    send('move', selected + square);
    selected = null;
  } else {
    selected = position.get(square)?.color === position.turn() ? square : null;
    promotion = null;
  }
  draw();
}
function clocks() {
  if (!game || !user || !dialog.open) return;
  const me = game.Players.indexOf(user.Name);
  game.Players.forEach((name, i) => {
    const ms = i === game.Turn && !game.Result ? game.Deadline - Date.now() - skew : game.Clock[i];
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    $(i === me ? 'clock-me' : 'clock-them').textContent =
      name + ' (' + game.Ratings[i] + ') · ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  });
}
setInterval(clocks, 250);
function draw() {
  $('live').hidden = false;
  $('queue').hidden = $('logout').hidden = !game.Result;
  $('live-actions').hidden = !!game.Result;
  $('live-promotion').hidden = !promotion;
  $('offer').textContent = !game.Offer ? 'Offer draw' : game.Offer === user.Name ? 'Draw offered' : 'Accept draw';
  $('offer').disabled = game.Offer === user.Name;
  const change = game.Deltas?.[game.Players.indexOf(user.Name)];
  const rated = Number.isFinite(change) ? ' · ' + (change > 0 ? '+' : change < 0 ? '−' : '±') + Math.abs(change) + ' rating' : '';
  $('live-turn').textContent = game.Result ? game.Result + ' · ' + game.Reason + rated :
    game.Players[game.Turn] === user.Name ? 'Your move' : 'Waiting for opponent';
  $('live-moves').textContent = (game.Moves || []).map((m, i) => (i % 2 ? '' : (i / 2 + 1) + '. ') + m).join(' ');
  const board = $('live-board');
  const black = game.Players[1] === user.Name;
  const legal = selected ? position.moves({ square: selected, verbose: true }).map(m => m.to) : [];
  board.replaceChildren();
  for (const rank of black ? '12345678' : '87654321') for (const file of black ? 'hgfedcba' : 'abcdefgh') {
    const square = file + rank;
    const p = position.get(square);
    const button = document.createElement('button');
    button.className = 'square';
    button.classList.toggle('dark', (file.charCodeAt(0) + Number(rank)) % 2 === 0);
    button.classList.toggle('selected', square === selected);
    button.classList.toggle('legal', legal.includes(square));
    button.classList.toggle('occupied', !!p);
    button.classList.toggle('check', p?.type === 'k' && p.color === position.turn() && position.isCheck());
    button.setAttribute('aria-label', square + (p ? ' ' + p.color + p.type : ''));
    if (p) button.innerHTML = pieceSvg(p.type, p.color);
    button.onclick = () => choose(square);
    board.append(button);
  }
  clocks();
}
$('live-promotion').onclick = event => {
  if (promotion && event.target.dataset.piece) send('move', promotion + event.target.dataset.piece);
};
action('offer', () => send('draw'));
action('live-resign', () => { if (confirm('Resign this rated game?')) send('resign'); });
action('open-online', async () => {
  dialog.showModal();
  if (!connected() && !user) {
    user = await api('users/me').catch(() => null);
    account();
    if (user) connect();
  }
  if (game) clocks();
});
action('close-online', () => dialog.close());
$('online-login').onsubmit = async event => {
  event.preventDefault();
  try {
    user = await api('auth/' + event.submitter.value, 'POST', Object.fromEntries(new FormData(event.target)));
    event.target.reset();
    account(); connect();
  } catch (error) { notice(error.message); }
};
action('logout', async () => {
  await api('auth/logout', 'POST');
  user = game = null;
  socket?.close(); socket = null;
  $('online-list').replaceChildren();
  account(); queueState(false); notice('Signed out');
});
action('queue', async () => {
  if (!connected()) throw new Error('Waiting for connection');
  await api('matchmaking', queued ? 'DELETE' : 'POST');
  if (game && !game.Result) return;
  queueState(!queued);
  notice(queued ? 'Searching for a player…' : 'Search cancelled');
});
function list(title, rows) {
  const root = $('online-list');
  const heading = document.createElement('h3');
  heading.textContent = title;
  root.replaceChildren(heading);
  if (!rows.length) root.append('No entries yet.');
  for (const row of rows) root.append(row);
}
action('rankings', async () => {
  list('Leaderboard', (await api('leaderboard')).map((u, i) => {
    const p = document.createElement('p');
    p.textContent = (i + 1) + '. ' + u._id + ' · ' + u.rating + ' Elo · ' + u.wins + '/' + u.played + ' wins';
    return p;
  }));
});
action('my-games', async () => {
  list('Recent games', (await api('games')).map(g => {
    const row = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = g.Mode + ' · ' + g.Players.join(' vs ') + ' · ' + (g.Result || 'Live') + ' · ' + new Date(g.Created).toLocaleDateString();
    row.append(label);
    row.ontoggle = async () => {
      if (!row.open || row.childNodes.length > 1) return;
      try {
        const { game: saved } = await api('games/' + g.ID);
        row.append(saved.PGN || (saved.Moves || []).join(' ') || 'No moves');
      } catch (e) { notice(e.message); }
    };
    return row;
  }));
});
const saveGame = data => api('games', 'POST', data);
const savePuzzle = data => api('puzzles', 'POST', data);
window.addEventListener('practice-finished', e => {
  if (user) saveGame(e.detail).catch(() => notice('Practice game saved only on this device.'));
});
window.addEventListener('puzzle-changed', e => {
  if (user && user.Name === e.detail.owner) savePuzzle(e.detail.puzzle).catch(() => notice('Puzzle saved only on this device.'));
});
action('sync-local', async () => {
  const saved = JSON.parse(localStorage.getItem('chessai.session.v1') || 'null');
  const owner = user.Name;
  if (saved?.pgn) {
    const local = new Chess();
    local.loadPgn(saved.pgn);
    const loser = saved.resigned ? saved.playerColor : local.turn();
    const Result = saved.resigned || local.isCheckmate() ? (loser === 'w' ? '0-1' : '1-0') : local.isDraw() ? '1/2-1/2' : '*';
    await saveGame({ PGN: saved.pgn, Result });
  }
  await syncPuzzles(owner, []);
  notice('Current practice game and account puzzles synced.');
});
action('import-guest', async () => {
  const owner = user.Name;
  const guest = JSON.parse(localStorage.getItem('chessai.training.v1') || '{}');
  if (!guest.puzzles?.length) return notice('No guest puzzles saved on this device.');
  if (!confirm('Copy ' + guest.puzzles.length + ' guest puzzles on this device to ' + owner + '?')) return;
  await syncPuzzles(owner, guest.puzzles);
  notice('Guest puzzles copied to ' + owner + '.');
});
async function syncPuzzles(owner, guest) {
  const check = () => {
    if (user?.Name !== owner) throw new Error('Account changed during sync');
  };
  check();
  const remote = (await api('puzzles')).map(row => row.data);
  check();
  restorePuzzles(owner, [...remote, ...guest]);
  for (const p of trainingPuzzles(owner)) {
    check();
    const match = remote.find(q => q.fen === p.fen && q.best === p.best);
    if (!match || p.attempts > match.attempts || p.solvedCount > match.solvedCount) await savePuzzle(p);
  }
  check();
}
api('users/me').then(profile => { user = profile; account(); connect(); }).catch(() => {});
