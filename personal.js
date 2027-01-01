import { Chess } from '/vendor/chess.js';

const KEY = 'chessai.partner.v1';
const MIN_RATING = 400;
const MAX_RATING = 2200;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const validNumber = value => typeof value === 'number' && Number.isFinite(value);
const ratingValue = value => Math.round(clamp(validNumber(value) ? value : 800, MIN_RATING, MAX_RATING));
const legacyRating = difficulty => ({ easy: 600, medium: 1000, hard: 1600 })[difficulty] || 800;
const difficultyFor = rating => rating < 700 ? 'easy' : rating < 1400 ? 'medium' : 'hard';

/* Step size (K) for one game. The first rated games move the rating a lot so
   it finds the right neighbourhood quickly; it then settles toward a small,
   steady step: 80 for game one, about 34 by game ten, about 19 by game 25. */
export const kFactor = games => 16 + 64 * Math.exp(-Math.max(0, validNumber(games) ? games : 0) / 8);
const expectedScore = (own, other) => 1 / (1 + 10 ** ((other - own) / 400));

/* Two parts, both scaled by K:
   - the Elo result term, K x (score - expected score against the opponent level);
   - a move-quality term comparing the level the player's moves resembled with
     the player's own rating, so playing like 800 costs far more than playing
     like 1400 for a player rated around 1500.
   The median protects a good game from one disastrous move; the capped mean
   still accounts for that move. The move-quality scale is a heuristic and has
   not been fitted against rated populations. */
export function calibrate({ rating = 800, opponent, score = .5, analysis, games = 0 } = {}) {
  const current = ratingValue(rating);
  const level = ratingValue(validNumber(opponent) ? opponent : current);
  const result = validNumber(score) ? clamp(score, 0, 1) : .5;
  const k = kFactor(games);
  const expected = expectedScore(current, level);
  const resultChange = k * (result - expected);
  const outcome = result === 1 ? 'Win' : result === 0 ? 'Loss' : 'Draw';
  const signed = value => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value)}`;
  const pace = `Step size ${Math.round(k)}${k > 40 ? ' (early games move the rating faster)' : k > 20 ? ' (settling)' : ' (settled)'}.`;
  const valid = analysis && validNumber(analysis.meanLossCp) && analysis.meanLossCp >= 0 &&
    validNumber(analysis.medianLossCp) && analysis.medianLossCp >= 0 &&
    validNumber(analysis.samples) && validNumber(analysis.totalMoves) && analysis.totalMoves > 0;
  const samples = valid ? Math.max(0, Math.floor(analysis.samples)) : 0;
  if (samples < 3) {
    // Too little evidence to judge how the moves were played: plain Elo only.
    const next = ratingValue(current + Math.round(resultChange));
    return { rating: next, delta: next - current, resultDelta: next - current, qualityDelta: 0,
      k: Math.round(k), expected, opponent: level, confidence: 0, samples,
      reason: `${outcome} against a ${level} opponent: ${signed(next - current)}. ${samples ? 'Too few moves were analyzed to judge move quality.' : 'Move-quality analysis was unavailable.'} ${pace}` };
  }
  const coverage = clamp(samples / analysis.totalMoves, 0, 1);
  const confidence = clamp(samples / 12, 0, 1) * Math.sqrt(coverage);
  const median = Math.min(1000, analysis.medianLossCp);
  const cappedMean = Math.min(1000, analysis.meanLossCp, median + 80);
  const robustLossCp = .75 * median + .25 * cappedMean;
  const performance = clamp(2200 - 500 * Math.log2(1 + robustLossCp / 15), MIN_RATING, MAX_RATING);
  const qualityChange = k * confidence * (2 * expectedScore(performance, current) - 1);
  const rawDelta = Math.round(resultChange + qualityChange);
  const next = ratingValue(current + rawDelta);
  const delta = next - current;
  const resultDelta = Math.round(resultChange);
  const qualityDelta = rawDelta - resultDelta;
  const limitDelta = delta - rawDelta;
  const limitNote = limitDelta ? ` Rating limit adjustment: ${signed(limitDelta)}.` : '';
  return { rating: next, delta, resultDelta, qualityDelta, limitDelta, k: Math.round(k), expected,
    opponent: level, confidence, samples, robustLossCp, performance: Math.round(performance),
    reason: `${outcome} against a ${level} opponent: ${signed(resultDelta)}. Move quality resembled about ${Math.round(performance)} play (${samples} of ${Math.floor(analysis.totalMoves)} moves analyzed): ${signed(qualityDelta)}.${limitNote} ${pace}` };
}

let state = { adaptive: true, style: 'balanced', rating: 800, elo: 800, played: 0, results: [], snapshots: [], past: '', lastChange: null };
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (saved && Array.isArray(saved.results) && Array.isArray(saved.snapshots)) {
    state = { ...state, ...saved };
    state.adaptive = typeof saved.adaptive === 'boolean' ? saved.adaptive : true;
    state.rating = ratingValue(saved.rating);
    // Profiles saved before the player rating existed used one number for both.
    state.elo = ratingValue(validNumber(saved.elo) ? saved.elo : saved.rating);
    state.played = validNumber(saved.played) && saved.played >= 0 ? Math.floor(saved.played) : saved.results.length;
    state.style = ['balanced', 'attacking', 'careful'].includes(state.style) ? state.style : 'balanced';
    state.results = state.results.slice(-100);
    state.snapshots = state.snapshots.slice(-20).filter(item => item && typeof item.id === 'string')
      .map(item => ({ ...item, rating: ratingValue(validNumber(item.rating) ? item.rating : legacyRating(item.difficulty)) }));
    if (!state.snapshots.some(item => item.id === state.past)) state.past = '';
    // Notes written by the earlier single-number model no longer describe a rating change.
    if (!validNumber(state.lastChange?.k)) state.lastChange = null;
  }
} catch { /* Optional profile corruption must not block chess. */ }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch { document.getElementById('partner-note')?.append(' Profile storage is unavailable.'); }
}
function snapshot() { return state.snapshots.find(item => item.id === state.past); }
export function chooseDifficulty(requested) {
  const prior = snapshot();
  return prior ? difficultyFor(prior.rating) : state.adaptive ? difficultyFor(state.rating) : requested;
}
export function engineOptions() { return { rating: snapshot()?.rating || state.rating, style: snapshot()?.style || state.style }; }
export function playerRating() { return { rating: state.elo, games: state.played, provisional: state.played < 10 }; }
/* The stored outcome of one finished game, or null when it was not rated. */
export function ratingResult(playerColor, moves) {
  const identity = playerColor + ':' + moves.join(' ');
  const found = state.results.find(item => item.identity === identity);
  return found && validNumber(found.elo) ? found : null;
}
export function setPracticeRating(value) {
  const numeric = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!validNumber(numeric)) return false;
  // The opponent level is a setting; changing it never edits the player's rating.
  state.rating = ratingValue(numeric);
  state.past = '';
  save(); refresh();
  return state.rating;
}
export function describePartner() {
  return `${snapshot() ? 'Past opponent settings' : 'Opponent level'} · ${engineOptions().rating}`;
}
export function ratingContext() { return { opponent: engineOptions().rating, rated: !state.past }; }
export function recordCompletedGame({ pgn, playerColor, difficulty, resigned = false, analysis, opponent, rated = !state.past } = {}) {
  if (!['w', 'b'].includes(playerColor)) return null;
  const game = new Chess();
  try { game.loadPgn(pgn); } catch { return null; }
  const moves = game.history();
  if ((!game.isGameOver() && !resigned) || game.getHeaders().SetUp === '1' || moves.length < 8 || !rated) return null;
  const identity = playerColor + ':' + moves.join(' ');
  if (state.results.some(item => item.identity === identity)) return null;
  const score = resigned ? 0 : game.isDraw() ? .5 : game.turn() === playerColor ? 0 : 1;
  // Analysis takes a while; the caller passes the level the game was played at
  // in case the setting has been changed for a new game since.
  const playedRating = validNumber(opponent) ? ratingValue(opponent) : state.rating;
  const change = calibrate({ rating: state.elo, opponent: playedRating, score, analysis, games: state.played });
  const date = new Date().toISOString();
  state.elo = change.rating;
  state.played += 1;
  state.results.push({ identity, score, rating: playedRating, difficulty, date,
    analysis: analysis ? { meanLossCp: analysis.meanLossCp, medianLossCp: analysis.medianLossCp,
      samples: analysis.samples, totalMoves: analysis.totalMoves } : null,
    delta: change.delta, elo: change.rating, k: change.k, performance: change.performance ?? null, reason: change.reason });
  state.results = state.results.slice(-100);
  state.lastChange = { ...change, date };
  state.snapshots.push({ id: `${Date.now()}-${state.results.length}`, date, rating: playedRating,
    difficulty: difficultyFor(playedRating), style: state.style });
  state.snapshots = state.snapshots.slice(-20);
  // Optional: keep the same gap between the opponent and the player as they improve.
  if (state.adaptive && state.rating === playedRating) state.rating = ratingValue(state.rating + change.delta);
  save(); refresh();
  return state.lastChange;
}
function refresh() {
  const count = document.getElementById('partner-progress');
  if (!count) return;
  document.getElementById('partner-rating').value = String(engineOptions().rating);
  count.textContent = `Your rating: ${state.elo}${state.played < 10 ? ' (provisional)' : ''} · ${state.played} rated game${state.played === 1 ? '' : 's'} · next game step size ${Math.round(kFactor(state.played))}.`;
  const explanation = document.getElementById('partner-adjustment');
  if (state.lastChange) {
    const delta = Number(state.lastChange.delta) || 0;
    explanation.textContent = `Last change: ${delta > 0 ? '+' : delta < 0 ? '−' : '±'}${Math.abs(delta)}. ${state.lastChange.reason}`;
  } else explanation.textContent = 'Your rating starts at 800. Each completed game changes it, by a lot at first and less as it settles.';
  const select = document.getElementById('partner-past');
  select.replaceChildren(new Option('Current practice partner', ''));
  state.snapshots.forEach((item, index) => select.add(new Option(`${index + 1}. ${new Date(item.date).toLocaleDateString()} · ${item.rating} · ${item.style}`, item.id)));
  select.value = state.past;
}
export function mountPersonal() {
  if (document.getElementById('personal-partner')) return;
  const root = document.createElement('section');
  root.id = 'personal-partner'; root.className = 'training-room';
  root.innerHTML = `<div class="training-heading"><div><h2>Configure opponent</h2></div></div><div class="training-grid"><section class="training-panel"><h3>Opponent level and your rating</h3><label for="partner-rating">Opponent level</label><input id="partner-rating" type="number" min="400" max="2200" step="1" inputmode="numeric" aria-describedby="partner-progress"><label><input id="partner-adaptive" type="checkbox"> Move the opponent level with my rating after each game</label><p id="partner-progress" role="status"></p><p id="partner-adjustment" role="status"></p><p class="training-note">Ratings run from 400 to 2200. After each game your rating changes in two parts: the result against the opponent level you chose (beating a stronger opponent gains more, losing to one costs less), and how your sampled moves compared with your own rating (playing far below it costs much more than playing slightly below it). Your first games move the rating in big steps, up to 80 per part; the step shrinks toward 16 as the rating settles. Move quality is estimated from sampled engine evaluations, so this is a practice rating rather than an official one.</p><label for="partner-style">Rival preference</label><select id="partner-style"><option value="balanced">Balanced</option><option value="attacking">Attacking</option><option value="careful">Careful</option></select><p class="training-note">Rival preferences are presets, not a learned imitation of you. Changes affect the next engine request.</p><div class="training-actions"><a class="button primary" href="#play">Play this opponent</a></div></section><section class="training-panel"><h3>Previous settings</h3><label for="partner-past">Saved practice settings</label><select id="partner-past"></select><p>Completed games save the dated opponent level and rival preference. Select an earlier setting to challenge it again.</p><p class="training-note">Settings replay does not reproduce your personal move choices. Position rematches and games shorter than eight plies are not rated.</p><p id="partner-note" role="status">Your practice profile is stored on this device.</p></section></div>`;
  document.querySelector('footer').before(root);
  document.getElementById('partner-adaptive').checked = state.adaptive;
  document.getElementById('partner-style').value = state.style;
  document.getElementById('partner-rating').addEventListener('change', event => {
    if (setPracticeRating(event.target.value) === false) event.target.value = String(engineOptions().rating);
  });
  document.getElementById('partner-adaptive').addEventListener('change', event => { state.adaptive = event.target.checked; state.past = ''; save(); refresh(); });
  document.getElementById('partner-style').addEventListener('change', event => { state.style = event.target.value; state.past = ''; save(); refresh(); });
  document.getElementById('partner-past').addEventListener('change', event => { state.past = event.target.value; save(); refresh(); });
  refresh();
}
