// Summarise extracted fights into public/data/calibration.json: what really
// happens in 1v1s, 1v2s, ganks and teamfights per rank band and soul bracket,
// plus per-hero shooting, escape and damage-source numbers.

export const BANDS = {
  all: [0, 116],
  low: [0, 49], // Initiate - Arcanist
  mid: [50, 79], // Ritualist - Oracle
  high: [80, 116], // Phantom - Eternus
};

export const BRACKETS = {
  all: [0, Infinity],
  lane: [0, 8000],
  early: [8000, 18000],
  mid: [18000, 30000],
  late: [30000, Infinity],
};

/** situation from one player's point of view; matches the simulator's scenario ids */
export function situation(allies, enemies) {
  if (allies >= 4 || enemies >= 4) return "6v6";
  return `${allies}v${enemies}`;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const r3 = (x) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);

function newCell() {
  return { n: 0, died: 0, low: 0, escaped: 0, kills: 0, wipes: 0, durs: [], ttks: [], deathTs: [] };
}
function addRow(cell, fight, row) {
  cell.n++;
  cell.died += row.died;
  cell.low += row.low;
  cell.escaped += row.escaped;
  cell.kills += fight.rows.filter((r) => r.died && r.killer === row.slot).length;
  const enemies = fight.rows.filter((r) => r.team !== row.team);
  if (enemies.every((r) => r.died)) cell.wipes++;
  cell.durs.push(fight.dur);
  if (row.ttk != null) cell.ttks.push(row.ttk);
  if (row.deathT != null) cell.deathTs.push(row.deathT);
}
function finishCell(c) {
  return {
    n: c.n,
    death: r3(c.died / c.n),
    escape: c.low ? r3(c.escaped / c.low) : null,
    lowRate: r3(c.low / c.n),
    kills: r3(c.kills / c.n),
    wipe: r3(c.wipes / c.n),
    duration: median(c.durs),
    ttk: r3(median(c.ttks)),
    timeToDeath: median(c.deathTs),
  };
}

export function aggregate(extracts, { minCell = 30 } = {}) {
  const inBand = (badge, b) => badge != null && badge >= BANDS[b][0] && badge <= BANDS[b][1];
  const sit = {}; // band -> bracket -> situation -> cell
  const heroes = {}; // hero -> band -> accum
  const skill = {}; // band -> {hits, crits, shotsHit, shotsMissed}
  let fights = 0;

  for (const m of extracts) {
    const bands = Object.keys(BANDS).filter((b) => b === "all" || inBand(m.badge, b));
    for (const b of bands) {
      skill[b] ??= { heroHits: 0, heroCrits: 0, shotsHit: 0, shotsMissed: 0, acc: [], hs: [] };
      for (const p of m.players) {
        const s = skill[b];
        s.heroHits += p.heroHits;
        s.heroCrits += p.heroCrits;
        s.shotsHit += p.shotsHit;
        s.shotsMissed += p.shotsMissed;
        const h = ((heroes[p.hero] ??= {})[b] ??= { fights: newCell(), one: newCell(), out: newCell(), heroHits: 0, heroCrits: 0, shotsHit: 0, shotsMissed: 0, groups: {}, sources: {}, games: 0 });
        h.games++;
        h.heroHits += p.heroHits;
        h.heroCrits += p.heroCrits;
        h.shotsHit += p.shotsHit;
        h.shotsMissed += p.shotsMissed;
        for (const [k, v] of Object.entries(p.damage?.groups ?? {})) h.groups[k] = (h.groups[k] ?? 0) + v;
        for (const [k, v] of Object.entries(p.damage?.sources ?? {})) h.sources[k] = (h.sources[k] ?? 0) + v;
      }
    }
    for (const f of m.fights) {
      fights++;
      for (const row of f.rows) {
        const allies = f.rows.filter((r) => r.team === row.team).length;
        const enemies = f.rows.length - allies;
        const key = situation(allies, enemies);
        const brackets = Object.keys(BRACKETS).filter((k) => row.nw >= BRACKETS[k][0] && row.nw < BRACKETS[k][1]);
        for (const b of bands) {
          for (const br of brackets) {
            const cell = (((sit[b] ??= {})[br] ??= {})[key] ??= newCell());
            addRow(cell, f, row);
          }
          const h = heroes[row.hero]?.[b];
          if (!h) continue;
          addRow(h.fights, f, row);
          if (key === "1v1") addRow(h.one, f, row);
          if (key === "1v2" || key === "1v3") addRow(h.out, f, row);
        }
      }
    }
  }

  const situations = {};
  for (const [b, brs] of Object.entries(sit))
    for (const [br, keys] of Object.entries(brs))
      for (const [k, c] of Object.entries(keys)) if (c.n >= minCell) ((situations[b] ??= {})[br] ??= {})[k] = finishCell(c);

  const heroOut = {};
  for (const [hero, bands] of Object.entries(heroes))
    for (const [b, h] of Object.entries(bands)) {
      if (h.games < 10) continue;
      const g = h.groups;
      const total = (g.Bullet ?? 0) + (g.Ability ?? 0) + (g.Melee ?? 0) + (g.Misc ?? 0) + (g.UnknownAbility ?? 0);
      const srcTotal = Object.values(h.sources).reduce((s, v) => s + v, 0);
      (heroOut[hero] ??= {})[b] = {
        games: h.games,
        headshot: h.heroHits ? r3(h.heroCrits / h.heroHits) : null,
        accuracy: h.shotsHit ? r3(h.shotsHit / (h.shotsHit + h.shotsMissed)) : null,
        fights: finishCell(h.fights),
        oneVsOne: h.one.n >= minCell / 2 ? finishCell(h.one) : null,
        outnumbered: h.out.n >= minCell / 2 ? finishCell(h.out) : null,
        damageShare: total
          ? { bullet: r3((g.Bullet ?? 0) / total), ability: r3(((g.Ability ?? 0) + (g.UnknownAbility ?? 0)) / total), melee: r3((g.Melee ?? 0) / total), misc: r3((g.Misc ?? 0) / total) }
          : null,
        // share of the hero's damage per source class name (abilities, weapon, items)
        sources: Object.fromEntries(
          Object.entries(h.sources)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([k, v]) => [k, r3(v / srcTotal)]),
        ),
      };
    }

  const skillOut = {};
  for (const [b, s] of Object.entries(skill))
    skillOut[b] = {
      headshot: r3(s.heroCrits / Math.max(1, s.heroHits)),
      // includes shots at troopers/neutrals, so it's an upper bound for hero fights
      accuracy: r3(s.shotsHit / Math.max(1, s.shotsHit + s.shotsMissed)),
    };

  return {
    meta: {
      generatedAt: new Date().toISOString(),
      matches: extracts.length,
      fights,
      matchesPerBand: Object.fromEntries(Object.keys(BANDS).map((b) => [b, extracts.filter((m) => b === "all" || inBand(m.badge, b)).length])),
      bands: BANDS,
      brackets: Object.fromEntries(Object.entries(BRACKETS).map(([k, [a, b]]) => [k, [a, Number.isFinite(b) ? b : null]])),
    },
    skill: skillOut,
    situations,
    heroes: heroOut,
  };
}
