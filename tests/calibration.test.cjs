const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Chess } = require('../server/node_modules/chess.js');

async function loadProfile(saved) {
  const storage = new Map(saved ? [['chessai.partner.v1', JSON.stringify(saved)]] : []);
  const context = vm.createContext({
    localStorage: { getItem: name => storage.get(name) || null, setItem: (name, value) => storage.set(name, value) },
    document: { getElementById: () => null },
  });
  const chess = new vm.SyntheticModule(['Chess'], function () { this.setExport('Chess', Chess); }, { context });
  const profile = new vm.SourceTextModule(fs.readFileSync(path.join(__dirname, '../personal.js'), 'utf8'), { context });
  await profile.link(() => chess);
  await profile.evaluate();
  return { api: profile.namespace, saved: () => JSON.parse(storage.get('chessai.partner.v1') || 'null') };
}

const quality = (meanLossCp, medianLossCp, samples = 12, totalMoves = 12) => ({ meanLossCp, medianLossCp, samples, totalMoves });

test('the step is largest for the first games and settles as more games are rated', async () => {
  const { api: { calibrate, kFactor } } = await loadProfile();
  assert.equal(kFactor(0), 80);
  assert.ok(kFactor(10) < 40 && kFactor(25) < 20 && kFactor(1000) >= 16);
  for (let games = 0; games < 60; games++) assert.ok(kFactor(games + 1) < kFactor(games));
  const input = { rating: 1200, opponent: 1200, score: 0, analysis: quality(120, 100) };
  const first = calibrate({ ...input, games: 0 });
  const thirtieth = calibrate({ ...input, games: 29 });
  assert.ok(first.delta < 0 && thirtieth.delta < 0);
  assert.ok(Math.abs(first.delta) > 3 * Math.abs(thirtieth.delta), `${first.delta} vs ${thirtieth.delta}`);
  assert.equal(calibrate({ rating: 1200, opponent: 1200, score: 1, games: 0 }).delta, 40);
  assert.equal(calibrate({ rating: 1200, opponent: 1200, score: 1, games: 1000 }).delta, 8);
});

test('at a 1500 setting, playing like 800 costs far more than playing like 1400', async () => {
  const { api: { calibrate } } = await loadProfile();
  // Median losses chosen so the move-quality scale lands near 800 and 1400.
  const like800 = calibrate({ rating: 1500, opponent: 1500, score: 0, games: 20, analysis: quality(90, 90) });
  const like1400 = calibrate({ rating: 1500, opponent: 1500, score: 0, games: 20, analysis: quality(31, 31) });
  assert.ok(Math.abs(like800.performance - 800) < 60, String(like800.performance));
  assert.ok(Math.abs(like1400.performance - 1400) < 60, String(like1400.performance));
  assert.ok(like800.delta < like1400.delta && like1400.delta < 0, `${like800.delta} vs ${like1400.delta}`);
  assert.ok(like800.qualityDelta < 3 * like1400.qualityDelta, `${like800.qualityDelta} vs ${like1400.qualityDelta}`);
  assert.equal(like800.delta, like800.resultDelta + like800.qualityDelta);
  assert.match(like800.reason, /Loss against a 1500 opponent: −\d+\. Move quality resembled about \d+ play/);
});

test('the opponent level sets the stakes: upsets pay more and expected losses cost less', async () => {
  const { api: { calibrate } } = await loadProfile();
  const result = (opponent, score) => calibrate({ rating: 900, opponent, score, games: 20 }).delta;
  assert.ok(result(1500, 1) > result(900, 1) && result(900, 1) > result(500, 1));
  assert.ok(result(1500, 0) > result(900, 0) && result(900, 0) > result(500, 0));
  assert.ok(result(1500, 0) < 0 && result(1500, .5) > 0);
  // A 900 player who plays near 1400 against a 1500 setting gains even in defeat.
  assert.ok(calibrate({ rating: 900, opponent: 1500, score: 0, games: 20, analysis: quality(31, 31) }).delta > 0);
});

test('move quality matters alongside outcomes: a strong loss can improve and a poor win can decline', async () => {
  const { api: { calibrate } } = await loadProfile();
  const strongLoss = calibrate({ rating: 800, score: 0, analysis: quality(20, 15) });
  const weakWin = calibrate({ rating: 800, score: 1, analysis: quality(220, 180) });
  assert.ok(strongLoss.delta > 0, JSON.stringify(strongLoss));
  assert.ok(weakWin.delta < 0, JSON.stringify(weakWin));
  const strongWin = calibrate({ rating: 800, score: 1, analysis: quality(20, 15) });
  assert.ok(strongWin.delta >= strongLoss.delta);
  assert.match(strongLoss.reason, /Loss against a 800 opponent: −40\. Move quality resembled about 1671 play/);
});

test('one isolated blunder has bounded influence when most analyzed moves were strong', async () => {
  const { api: { calibrate } } = await loadProfile();
  const clean = calibrate({ rating: 800, score: 0, analysis: quality(20, 20) });
  const oneBlunder = calibrate({ rating: 800, score: 0, analysis: quality(180, 20) });
  const uniformlyPoor = calibrate({ rating: 800, score: 0, analysis: quality(180, 180) });
  assert.ok(oneBlunder.delta > 0);
  assert.ok(oneBlunder.delta >= clean.delta - 35);
  assert.ok(oneBlunder.delta > uniformlyPoor.delta);
  assert.equal(oneBlunder.robustLossCp, 40);
});

test('too little analysis falls back to the plain result and small coverage dampens the quality term', async () => {
  const { api: { calibrate } } = await loadProfile();
  const single = calibrate({ rating: 800, score: 1, analysis: quality(0, 0, 1, 30) });
  const limited = calibrate({ rating: 800, score: 1, analysis: quality(10, 10, 3, 30) });
  const complete = calibrate({ rating: 800, score: 1, analysis: quality(10, 10, 12, 12) });
  assert.equal(single.delta, 40);
  assert.equal(single.qualityDelta, 0);
  assert.equal(single.confidence, 0);
  assert.ok(limited.delta < complete.delta);
  assert.ok(limited.confidence < .1);
  assert.equal(calibrate({ rating: 800, score: 1 }).delta, 40);
  assert.match(calibrate({ rating: 800, score: 1 }).reason, /analysis was unavailable/);
});

test('numeric calibration bounds and malformed analysis stay finite', async () => {
  const { api: { calibrate } } = await loadProfile();
  for (const rating of [400, 2200, NaN, -100, 9999]) {
    for (const analysis of [quality(0, 0), quality(1000, 1000), quality(NaN, 0), quality(0, 0, 0, 0)]) {
      const result = calibrate({ rating, score: 0, analysis });
      assert.ok(Number.isFinite(result.rating));
      assert.ok(result.rating >= 400 && result.rating <= 2200);
      // Two terms of at most one first-game step (80) each.
      assert.ok(Math.abs(result.delta) <= 160);
    }
  }
});

test('rated games update the player rating, dedupe results, and exclude short games and position rematches', async () => {
  const profile = await loadProfile();
  const chess = new Chess();
  for (const move of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3', 'Bc5']) chess.move(move);
  const input = { pgn: chess.pgn(), playerColor: 'w', difficulty: 'medium', resigned: true, analysis: quality(10, 10, 4, 4) };
  assert.equal(profile.api.ratingResult('w', chess.history()), null);
  const change = profile.api.recordCompletedGame(input);
  // Four well-played moves soften a resignation (plain loss: −40) without erasing it.
  assert.ok(change.delta < 0 && change.delta > -40, String(change.delta));
  assert.deepEqual({ ...profile.api.playerRating() }, { rating: 800 + change.delta, games: 1, provisional: true });
  // With "move the opponent with me" on, the opponent keeps its gap to the player.
  assert.equal(profile.api.engineOptions().rating, 800 + change.delta);
  const stored = profile.api.ratingResult('w', chess.history());
  assert.equal(stored.delta, change.delta);
  assert.equal(stored.elo, 800 + change.delta);
  assert.equal(profile.api.recordCompletedGame(input), null);
  assert.equal(profile.saved().results.length, 1);
  assert.equal(profile.saved().played, 1);
  const short = new Chess(); short.move('e4');
  assert.equal(profile.api.recordCompletedGame({ ...input, pgn: short.pgn() }), null);
  chess.header('SetUp', '1', 'FEN', new Chess().fen());
  assert.equal(profile.api.recordCompletedGame({ ...input, pgn: chess.pgn() }), null);
  assert.equal(profile.saved().results.length, 1);
  assert.match(profile.api.describePartner(), /Opponent level/);
});

test('legacy snapshots migrate to numeric settings and keep the selected rival style', async () => {
  const profile = await loadProfile({ adaptive: true, style: 'careful', results: [],
    snapshots: [{ id: 'old', difficulty: 'hard', style: 'attacking', date: '2026-01-01' }], past: 'old' });
  assert.equal(profile.api.engineOptions().rating, 1600);
  assert.equal(profile.api.engineOptions().style, 'attacking');
  assert.equal(profile.api.chooseDifficulty('easy'), 'hard');
});

test('manual opponent level validates, rounds, clamps, persists, exits past settings, and leaves the player rating alone', async () => {
  const profile = await loadProfile({ adaptive: true, rating: 800, style: 'careful', results: [],
    snapshots: [{ id: 'old', rating: 1600, style: 'attacking', date: '2026-01-01' }], past: 'old' });
  assert.equal(profile.api.setPracticeRating('1200.6'), 1201);
  assert.equal(profile.api.engineOptions().rating, 1201);
  assert.equal(profile.api.engineOptions().style, 'careful');
  assert.equal(profile.saved().past, '');
  assert.equal(profile.saved().adaptive, true);
  assert.equal(profile.api.setPracticeRating(-20), 400);
  assert.equal(profile.api.setPracticeRating(9999), 2200);
  for (const invalid of ['', '  ', 'bad', null, undefined, true, {}, NaN, Infinity]) {
    assert.equal(profile.api.setPracticeRating(invalid), false);
    assert.equal(profile.api.engineOptions().rating, 2200);
  }
  const restored = await loadProfile(profile.saved());
  assert.equal(restored.api.engineOptions().rating, 2200);
  assert.equal(restored.api.playerRating().rating, 800);
  assert.equal(restored.saved().lastChange, null);
});

test('a new 800 player against a 1500 setting: the literal example, and a late level change', async () => {
  const chess = new Chess();
  for (const move of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3', 'Bc5']) chess.move(move);
  const run = async analysis => {
    const profile = await loadProfile();
    profile.api.setPracticeRating(1500);
    return profile.api.recordCompletedGame({ pgn: chess.pgn(), playerColor: 'w', resigned: true, analysis }).delta;
  };
  // Move quality is compared with the player's own rating (800 here), not the setting.
  assert.equal(await run(quality(90, 90)), -2);
  assert.equal(await run(quality(31, 31)), 73);
  const profile = await loadProfile();
  profile.api.setPracticeRating(1500);
  const change = profile.api.recordCompletedGame({ pgn: chess.pgn(), playerColor: 'w', resigned: true, opponent: 500 });
  assert.equal(change.opponent, 500);
  assert.equal(profile.saved().results[0].rating, 500);
  // The setting was changed after that game, so it is not shifted.
  assert.equal(profile.api.engineOptions().rating, 1500);
});

test('profiles saved by the single-number model keep that number as the player rating', async () => {
  const results = [{ identity: 'w:a', delta: 12 }, { identity: 'w:b', delta: -3 }];
  const profile = await loadProfile({ adaptive: false, rating: 1340, style: 'balanced', results, snapshots: [],
    lastChange: { rating: 1340, delta: 540, reason: 'Practice level set manually.' } });
  assert.deepEqual({ ...profile.api.playerRating() }, { rating: 1340, games: 2, provisional: true });
  assert.equal(profile.api.engineOptions().rating, 1340);
  assert.equal(profile.api.ratingResult('w', ['a']), null);
  const chess = new Chess();
  for (const move of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3', 'Bc5']) chess.move(move);
  profile.api.setPracticeRating(1500);
  const change = profile.api.recordCompletedGame({ pgn: chess.pgn(), playerColor: 'w', resigned: true });
  assert.ok(change.delta < 0 && change.opponent === 1500);
  assert.equal(profile.api.playerRating().rating, 1340 + change.delta);
  // Adjustment is off, so the chosen opponent level stays put.
  assert.equal(profile.api.engineOptions().rating, 1500);
});

test('mounted numeric input applies its bounds and restores invalid entries', async t => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<main><footer></footer></main>', { url: 'http://localhost:3001', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const context = dom.getInternalVMContext();
  const chess = new vm.SyntheticModule(['Chess'], function () { this.setExport('Chess', Chess); }, { context });
  const profile = new vm.SourceTextModule(fs.readFileSync(path.join(__dirname, '../personal.js'), 'utf8'), { context });
  await profile.link(() => chess);
  await profile.evaluate();
  profile.namespace.mountPersonal();
  const input = dom.window.document.getElementById('partner-rating');
  assert.equal(input.type, 'number');
  assert.equal(input.min, '400');
  assert.equal(input.max, '2200');
  assert.equal(input.value, '800');
  for (const [entered, expected] of [['100', '400'], ['9000', '2200'], ['', '2200'], ['1050', '1050']]) {
    input.value = entered;
    input.dispatchEvent(new dom.window.Event('change'));
    assert.equal(input.value, expected);
    assert.equal(profile.namespace.engineOptions().rating, Number(expected));
  }
});

test('analysis uses the finished game eligibility even after changing opponents', async () => {
  const chess = new Chess();
  for (const move of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3', 'Bc5']) chess.move(move);
  const game = { pgn: chess.pgn(), playerColor: 'w', resigned: true };
  const { api } = await loadProfile({ results: [], snapshots: [{ id: 'old', rating: 900 }], past: 'old' });
  const past = api.ratingContext();
  api.setPracticeRating(1100);
  assert.equal(api.recordCompletedGame({ ...game, ...past }), null);
  assert.equal(api.playerRating().games, 0);
  const normal = api.ratingContext();
  const restored = await loadProfile({ results: [], snapshots: [{ id: 'old', rating: 900 }], past: 'old' });
  assert.equal(restored.api.recordCompletedGame({ ...game, ...normal }).opponent, 1100);
  assert.equal(restored.api.playerRating().games, 1);
});

test('the rating floor and ceiling never count as move quality', async () => {
  const { api } = await loadProfile();
  for (const [rating, score, loss, adjustment] of [[400, 0, 300, 40], [2200, 1, 0, -40]]) {
    const result = api.calibrate({ rating, opponent: rating, score, analysis: quality(loss, loss) });
    assert.equal(result.qualityDelta, 0);
    assert.equal(result.limitDelta, adjustment);
    assert.equal(result.delta, 0);
    assert.match(result.reason, /Rating limit adjustment/);
  }
});
