// Calibration: the recalibration model, the time-ordered out-of-sample test and its gates, on synthetic
// markets whose true probabilities are known.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../server/diine/calibrate.mjs';

const HOUR = 3600e3;
const DAY = 24 * HOUR;

// n events of `per` markets each, closing over `days` days. The market price relates to the true
// probability by logit(price) = logit(true) / slope (slope > 1: prices compressed toward 50¢, the
// favourite–longshot pattern).
function synth({ n = 300, per = 2, slope = 1, seed = 3, venue = 'kalshi', spread = 2 } = {}) {
  const r = C.rng(seed);
  const out = [];
  const t0 = Date.UTC(2026, 10, 1);
  for (let e = 0; e < n; e++) {
    const closes = t0 + (e / n) * 40 * DAY;
    for (let j = 0; j < per; j++) {
      const id = `${venue}:M${e}-${j}`;
      const zTrue = (r() - 0.5) * 7;
      const q = C.sigmoid(zTrue);
      const y = r() < q ? 1 : 0;
      for (const h of C.CAL.horizons) {
        const z = zTrue / slope + (h / 168) * (r() - 0.5) * 0.2;
        const p = Math.min(99, Math.max(1, 100 * C.sigmoid(z)));
        out.push({ venue, market: id, event: `${venue}:E${e}`, category: 'Economics', closes, h, hours: h, t: closes - h * HOUR, p, bid: p - spread / 2, ask: p + spread / 2, spread, y });
      }
    }
  }
  return out;
}

test('the fit recovers a known miscalibration and stays at the price without data', () => {
  const m = C.fit(C.weightSamples(synth({ n: 600, slope: 1.4 })));
  assert.ok(m.converged);
  assert.ok(m.coef[1] > 1.15, `slope ${m.coef[1]}`);
  const empty = C.fit([]);
  assert.deepEqual(empty.coef, [0, 1, 0, 0]);
  const pr = C.predict(empty, 30, 24);
  assert.ok(Math.abs(pr.q - 0.3) < 1e-6);
});

test('out-of-sample test enables fair values when the correction helps', () => {
  const rep = C.evaluate(synth({ n: 600, slope: 1.5 }), { venue: 'kalshi' });
  assert.ok(rep.oos.markets >= C.CAL.minTestMarkets);
  assert.ok(rep.oos.brier.diff < 0, `brier diff ${rep.oos.brier.diff}`);
  assert.ok(rep.oos.logLoss.hi < 0, `log loss hi ${rep.oos.logLoss.hi}`);
  assert.equal(rep.gate.fairValue, true, rep.gate.reasons.join(' '));
  // Folds never train on markets closing after the test block starts.
  for (const f of rep.folds.filter((x) => !x.skipped)) assert.ok(f.trainMarkets > 0);
  assert.ok(rep.oos.ece.model <= rep.oos.ece.market + 0.01);
});

test('calibrated prices keep fair values off', () => {
  const rep = C.evaluate(synth({ n: 600, slope: 1 }), { venue: 'kalshi' });
  assert.equal(rep.gate.fairValue, false);
  assert.ok(rep.gate.reasons.length > 0);
  assert.equal(rep.gate.value, false);
});

test('too few markets give reasons, not numbers', () => {
  const rep = C.evaluate(synth({ n: 30, slope: 2 }), { venue: 'polymarket' });
  assert.equal(rep.oos, null);
  assert.equal(rep.gate.fairValue, false);
  assert.match(rep.gate.reasons[0], /Needs more resolved markets/);
});

test('simulated bets pay the spread and fee and are counted once per market', () => {
  const rows = synth({ n: 200, slope: 1.8 }).map((s) => ({ ...s, q: C.sigmoid(C.logitP(s.p / 100) * 1.8), w: 1 }));
  const bets = C.simulateBets(rows, 'kalshi');
  assert.ok(bets.length > 20);
  assert.equal(new Set(bets.map((b) => b.market)).size, bets.length);
  for (const b of bets) assert.ok(b.cost > (b.side === 'yes' ? b.p : 100 - b.p), 'cost includes half-spread and fee');
});

test('samples use only prices from before each horizon', () => {
  const closes = Date.UTC(2026, 11, 20, 12);
  const points = [];
  for (let t = closes - 10 * DAY; t <= closes; t += HOUR) points.push({ t, mid: t > closes - 30 * HOUR ? 90 : 40 });
  const ss = C.samplesFromHistory({ venue: 'polymarket', market: 'polymarket:1', category: 'Politics', closes, outcome: 'yes', points });
  const at = Object.fromEntries(ss.map((s) => [s.h, s.p]));
  assert.equal(at[6], 90);
  assert.equal(at[24], 90);
  assert.equal(at[72], 40);
  assert.ok(ss.every((s) => s.t <= closes - s.h * HOUR && s.y === 1));
  assert.equal(C.samplesFromHistory({ venue: 'polymarket', market: 'x', closes, outcome: null, points }).length, 0);
});

test('fair values and value checks stay inside the fitted domain', () => {
  const m = C.fit(C.weightSamples(synth({ n: 500, slope: 1.5 })));
  assert.equal(C.fairFor(m, { pCents: 99.5, hours: 24 }).outOfDomain, true);
  assert.equal(C.fairFor(m, { pCents: 30, hours: 2000 }).outOfDomain, true);
  const v = C.valueOf(m, { venue: 'kalshi', pCents: 12, bid: 11, ask: 13, hours: 48, category: 'Economics' });
  assert.ok(v && ['yes', 'no'].includes(v.side));
  assert.ok(v.edgeLo <= v.edgeCents && v.edgeCents <= v.edgeHi);
  assert.ok(v.posteriorPositive >= 0 && v.posteriorPositive <= 1);
  // Longshots priced too high under a slope > 1 model: the value is on No.
  assert.equal(v.side, 'no');
});
