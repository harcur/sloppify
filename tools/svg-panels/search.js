// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// The search for a good sheet layout: which attempts to try, in what order.
// Pure, no DOM. An attempt is plain data (see createPacker in layout.js), so
// attempts can be laid out on several workers at once.
//
// First a fixed set of starts: three packing orders, with later sheets
// keeping the original layout or not, and the next-best positions for sheet 1.
// Then a genetic search, modelled on SVGnest's (Jack Qiao, MIT; no code taken
// from it): a population of the best attempts so far, each an order of panels
// plus, optionally, a forced angle per panel. A child takes the first part of
// one parent's order and the rest in the other parent's order, then mutates:
// neighbours swap, a panel's angle changes. Children of the fittest are bred
// one at a time (a steady state), so busy workers never wait for a whole
// generation, and the best attempts always survive. Fitness is the layout's
// score: fewest sheets, then least panel area left over for the last sheet,
// then least of the last sheet used. A child may also take the panels that
// ended up on its parent's last sheet and place them first, so they find room
// on the sheets before it.

/**
 * Whether score a is better than b: [sheets, panel area on the last sheet,
 * area of the last sheet used], lower is better, in that order.
 */
export function better(a, b) {
  if (!b) return true;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i] ?? 0, e = i ? 1e-6 : 0;
    if (x < y - e) return true;
    if (x > y + e) return false;
  }
  return false;
}

export const POPULATION = 16;
const PULLS = ['top', 'box', 'nestle'];

const keyOf = (a) => `${a.order.join(',')}|${a.later ? 1 : 0}|${a.win}|${a.pull}|${a.turn ? a.turn.join(',') : ''}`;

/**
 * info: { count, windows, angles: [angles per panel], orders: [panel order] }, from createPacker.
 * Returns { next, report, compaction, best, attempts }:
 *   next(): an attempt to try, or null when there is nothing new to try;
 *   report(attempt, score, last): its result; last: the panels (0 .. count - 1) on its last sheet;
 *   compaction(): the best attempt so far in the placement styles not yet tried with it.
 */
export function createSearch(info, { seed = 1 } = {}) {
  const { count, windows, angles, orders } = info;
  let s = Math.max(1, Math.floor(seed) % 2147483647);
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const int = (n) => Math.floor(rnd() * n);

  const tried = new Set();
  const starts = [];
  const add = (a) => { const key = keyOf(a); if (!tried.has(key)) { tried.add(key); starts.push(a); } };
  for (const order of orders) for (const later of [true, false]) add({ order, later, win: 0, pull: 'top', turn: null });
  for (let win = 1; win < windows; win++) add({ order: orders[0] || [], later: false, win, pull: 'top', turn: null });

  const pop = []; // [{ attempt, score, key }], best first
  const state = { best: null, attempts: 0 };

  const report = (attempt, score, last = null) => {
    state.attempts++;
    if (!score) return;
    if (better(score, state.best && state.best.score)) state.best = { attempt, score };
    const key = keyOf(attempt);
    if (pop.some((p) => p.key === key)) return;
    if (pop.length >= POPULATION && !better(score, pop.at(-1).score)) return;
    let i = pop.length;
    while (i > 0 && better(score, pop[i - 1].score)) i--;
    pop.splice(i, 0, { attempt, score, key, last: score[0] > 1 && last && last.length ? last : null });
    if (pop.length > POPULATION) pop.pop();
  };

  // The fitter of two picked at random (the population is sorted, best first).
  const pickEntry = () => pop[Math.min(int(pop.length), int(pop.length))];
  const pick = () => pickEntry().attempt;

  // The panels left over for the last sheet go first (some of them, at times),
  // the rest keeping their order.
  const promote = (entry) => {
    let first = entry.last;
    if (first.length > 1 && rnd() < 0.5) first = first.filter(() => rnd() < 0.5);
    if (!first.length) first = [entry.last[int(entry.last.length)]];
    const inFirst = new Set(first);
    return first.concat(entry.attempt.order.filter((k) => !inFirst.has(k)));
  };

  const breed = () => {
    const ea = pickEntry();
    const a = ea.attempt;
    if (ea.last && rnd() < 0.25) return { ...a, order: promote(ea) };
    const b = pop.length > 1 ? pick() : a;
    let order = a.order, turn = a.turn;
    if (b !== a && count > 1 && rnd() < 0.7) {
      // The first part of one parent's order, the rest in the other's.
      const cut = 1 + int(count - 1);
      const head = a.order.slice(0, cut), inHead = new Set(head);
      order = head.concat(b.order.filter((k) => !inHead.has(k)));
      if (a.turn || b.turn) turn = Array.from({ length: count }, (_, k) => ((inHead.has(k) ? a.turn : b.turn) || [])[k] ?? -1);
    } else order = order.slice();
    // Mutation: about two neighbour swaps, sometimes a new angle for one panel.
    if (count > 1) {
      let swaps = 0;
      for (let i = 0; i + 1 < count; i++) {
        if (rnd() < 2 / count) { [order[i], order[i + 1]] = [order[i + 1], order[i]]; swaps++; }
      }
      if (!swaps) { const i = int(count - 1); [order[i], order[i + 1]] = [order[i + 1], order[i]]; }
    }
    if (count && rnd() < 0.3) {
      const k = int(count);
      if (angles[k] > 1) {
        turn = turn ? turn.slice() : new Array(count).fill(-1);
        turn[k] = int(angles[k] + 1) - 1;
        if (turn.every((v) => v < 0)) turn = null;
      }
    }
    if (turn && turn.every((v) => v < 0)) turn = null;
    let { later, win, pull } = a;
    if (rnd() < 0.1) later = !later;
    if (windows > 1 && rnd() < 0.1) win = int(windows);
    if (rnd() < 0.1) pull = PULLS[int(PULLS.length)];
    return { order, later, win, pull, turn };
  };

  const next = () => {
    if (starts.length) return starts.shift();
    if (!pop.length) return null;
    for (let n = 0; n < 20; n++) {
      const child = breed();
      const key = keyOf(child);
      if (tried.has(key)) continue;
      if (tried.size > 50000) tried.clear();
      tried.add(key);
      return child;
    }
    return null;
  };

  const compaction = () => {
    if (!state.best) return [];
    const a = state.best.attempt;
    const out = [];
    for (const pull of PULLS) {
      const c = { ...a, pull };
      const key = keyOf(c);
      if (!tried.has(key)) { tried.add(key); out.push(c); }
    }
    return out;
  };

  return {
    next, report, compaction,
    get best() { return state.best; },
    get attempts() { return state.attempts; },
  };
}

/**
 * Searches in this thread, for about budget milliseconds: most of it for the
 * fewest sheets, then the best attempt in the other placement styles, for the
 * most compact last sheet. packer: from createPacker.
 * Returns the best { sheets, score, attempt }, or null.
 */
export function searchSync(packer, budget = 2000, seed = 1) {
  const search = createSearch(packer.info, { seed });
  const start = Date.now();
  let best = null;
  const use = (a) => {
    const r = packer.run(a);
    search.report(a, r.score, r.last);
    if (better(r.score, best && best.score)) best = { ...r, attempt: a };
  };
  for (let a = search.next(); a; a = search.next()) {
    use(a);
    if (Date.now() - start >= budget * 0.6) break;
  }
  for (const a of search.compaction()) use(a);
  return best;
}

/**
 * The same search on several runners at once, such as workers, and able to
 * carry on for as long as wanted. runners: [{ run(attempt, best) }], each
 * resolving to { score, sheets } (sheets only when better than best), or
 * { error }. Returns { round, best, attempts }:
 *   round(ms, { stop, onBetter }): searches for about ms, then tries the
 *   best attempt in the other placement styles; resolves to the number of
 *   new attempts made (0: nothing new left to try). onBetter(best) on every
 *   better layout found; stop() ends the round early.
 */
export function createOptimiser(info, runners, { seed = 1 } = {}) {
  const search = createSearch(info, { seed });
  let best = null;
  const use = async (runner, a, onBetter) => {
    const r = await runner.run(a, best && best.score);
    if (!r || r.error) { search.report(a, null); return; }
    search.report(a, r.score, r.last);
    if (r.sheets && better(r.score, best && best.score)) {
      best = { sheets: r.sheets, score: r.score, attempt: a };
      onBetter(best);
    }
  };
  const round = async (ms, { stop = () => false, onBetter = () => {} } = {}) => {
    const end = Date.now() + ms;
    let made = 0;
    // There is always a first result, however short the round.
    const done = () => best && (stop() || Date.now() >= end);
    const pending = new Set();
    const work = async (runner) => {
      while (!done()) {
        const a = search.next();
        if (!a) {
          // Nothing to breed from yet: wait for another runner's result.
          if (!pending.size) return;
          await Promise.race(pending);
          continue;
        }
        made++;
        const p = use(runner, a, onBetter);
        pending.add(p);
        await p;
        pending.delete(p);
      }
    };
    await Promise.all(runners.map(work));
    if (!stop()) {
      const more = search.compaction();
      made += more.length;
      await Promise.all(more.map((a, i) => use(runners[i % runners.length], a, onBetter)));
    }
    return made;
  };
  return {
    round,
    get best() { return best; },
    get attempts() { return search.attempts; },
  };
}

/**
 * A runner for a worker speaking pack-worker.js's messages, for one set of
 * panels. post(message) sends to the worker; call receive(data) with every
 * message it sends back.
 */
export function portClient(post) {
  let n = 0, failed = false;
  const waiting = new Map();
  const ask = (msg) => new Promise((resolve) => {
    if (failed) { resolve({ error: true }); return; }
    n++;
    waiting.set(n, resolve);
    post({ ...msg, n });
  });
  return {
    init: (key, panels, sheet) => ask({ key, panels, sheet }),
    runner: (key) => ({ run: (attempt, best) => ask({ key, attempt, best }) }),
    clear: () => post({ clear: true }),
    receive(data) {
      const resolve = waiting.get(data.n);
      if (resolve) { waiting.delete(data.n); resolve(data); }
    },
    // A worker that failed: every answer still owed comes back as an error.
    fail() { failed = true; for (const resolve of waiting.values()) resolve({ error: true }); waiting.clear(); },
  };
}

/** A runner in this thread, for when workers can't start workers of their own. */
export function localRunner(packer) {
  return {
    run: async (attempt, best) => {
      // Let messages through between attempts, such as a request to stop.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const r = packer.run(attempt);
      return { score: r.score, last: r.last, sheets: better(r.score, best) ? r.sheets : null };
    },
  };
}
