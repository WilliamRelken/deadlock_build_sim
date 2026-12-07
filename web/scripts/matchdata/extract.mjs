// Turn one match's metadata (GET /v1/matches/{id}/metadata) into a compact
// list of fights: who was in contact with whom, everyone's HP over the fight,
// who died, who got low and lived (escapes). Plus per-player shooting stats
// and damage-by-source totals for hero-level calibration.
//
// Bump EXTRACT_VERSION whenever the output changes; cached extracts of older
// versions are re-fetched.
export const EXTRACT_VERSION = 1;

const METERS = 39.37; // world units per meter
const CONTACT_M = 30; // enemies this close are "in a fight"
const GAP_S = 6; // a fight ends after this long without contact
const LOW_HP = 35; // % hp counted as "low" for escapes
const MIN_HP_DROP = 20; // a fight must cost someone this much hp (or a life)

function positions(mi) {
  const mp = mi.match_paths;
  const out = new Map();
  if (!mp?.paths?.length) return out;
  for (const p of mp.paths) {
    const sx = (p.x_max - p.x_min) / mp.x_resolution;
    const sy = (p.y_max - p.y_min) / mp.y_resolution;
    out.set(p.player_slot, {
      x: p.x_pos.map((v) => (p.x_min + v * sx) / METERS),
      y: p.y_pos.map((v) => (p.y_min + v * sy) / METERS),
      hp: p.health,
      move: p.move_type,
    });
  }
  return out;
}

/** net worth at time t from the stats snapshots (linear interpolation) */
function netWorthAt(stats, t) {
  if (!stats?.length) return 0;
  let prev = { time_stamp_s: 0, net_worth: 0 };
  for (const s of stats) {
    if (s.time_stamp_s >= t) {
      const span = s.time_stamp_s - prev.time_stamp_s || 1;
      return Math.round(prev.net_worth + ((s.net_worth - prev.net_worth) * (t - prev.time_stamp_s)) / span);
    }
    prev = s;
  }
  return prev.net_worth;
}

function damageBySource(mi) {
  const dm = mi.damage_matrix;
  const out = new Map(); // slot -> { groups: {Bullet,...}, sources: {className: dmg} }
  if (!dm?.damage_dealers) return out;
  const det = dm.source_details;
  const GROUPS = new Set(["Bullet", "Ability", "Melee", "Misc", "UnknownAbility"]);
  for (const d of dm.damage_dealers) {
    if (!d.dealer_player_slot) continue;
    const rec = { groups: {}, sources: {} };
    for (const src of d.damage_sources) {
      const i = src.source_details_index;
      if (det.stat_type[i] !== 0) continue; // damage only
      const name = det.source_name[i];
      // damage arrays are cumulative per sample: the last value is the total
      const total = src.damage_to_players.filter((x) => x.target_player_slot > 0).reduce((s, x) => s + (x.damage.at(-1) ?? 0), 0);
      if (!total) continue;
      if (GROUPS.has(name)) rec.groups[name] = (rec.groups[name] ?? 0) + total;
      else rec.sources[name] = (rec.sources[name] ?? 0) + total;
    }
    out.set(d.dealer_player_slot, rec);
  }
  return out;
}

export function extractMatch(meta) {
  const mi = meta.match_info ?? meta;
  const pos = positions(mi);
  if (pos.size < 10) return null; // no path data for this match
  const players = mi.players.filter((p) => pos.has(p.player_slot));
  const bySlot = new Map(players.map((p) => [p.player_slot, p]));
  const slots = players.map((p) => p.player_slot);
  const len = Math.min(...slots.map((s) => pos.get(s).hp.length));
  const alive = (s, t) => (pos.get(s).hp[t] ?? 0) > 0;
  const dist = (a, b, t) => Math.hypot(pos.get(a).x[t] - pos.get(b).x[t], pos.get(a).y[t] - pos.get(b).y[t]);

  // ---- group contacts into fights ----
  const fights = [];
  let open = [];
  for (let t = 0; t < len; t++) {
    // union-find over enemy pairs in contact this second
    const parent = new Map(slots.map((s) => [s, s]));
    const find = (s) => (parent.get(s) === s ? s : (parent.set(s, find(parent.get(s))), parent.get(s)));
    const inContact = new Set();
    for (let i = 0; i < slots.length; i++)
      for (let j = i + 1; j < slots.length; j++) {
        const a = slots[i];
        const b = slots[j];
        if (bySlot.get(a).team === bySlot.get(b).team || !alive(a, t) || !alive(b, t)) continue;
        if (dist(a, b, t) > CONTACT_M) continue;
        parent.set(find(a), find(b));
        inContact.add(a);
        inContact.add(b);
      }
    const comps = new Map();
    for (const s of inContact) {
      const r = find(s);
      if (!comps.has(r)) comps.set(r, new Set());
      comps.get(r).add(s);
    }
    for (const comp of comps.values()) {
      const hits = open.filter((f) => [...comp].some((s) => f.players.has(s)));
      if (hits.length) {
        const f = hits[0];
        for (const o of hits.slice(1)) {
          for (const s of o.players) f.players.add(s);
          f.start = Math.min(f.start, o.start);
          open = open.filter((x) => x !== o);
        }
        for (const s of comp) f.players.add(s);
        f.last = t;
      } else open.push({ start: t, last: t, players: new Set(comp) });
    }
    for (const f of open.filter((f) => f.last < t - GAP_S)) fights.push(f);
    open = open.filter((f) => f.last >= t - GAP_S);
  }
  fights.push(...open);

  const deaths = new Map(players.map((p) => [p.player_slot, p.death_details ?? []]));
  const out = [];
  for (const f of fights) {
    const start = Math.max(0, f.start - 2);
    const end = Math.min(len - 1, f.last + 3);
    const rows = [];
    let significant = false;
    for (const s of f.players) {
      const hp = pos.get(s).hp;
      const hp0 = hp[start];
      let minHp = 100;
      let lowAt = null;
      for (let t = start; t <= end; t++)
        if (hp[t] > 0) {
          minHp = Math.min(minHp, hp[t]);
          if (hp[t] < LOW_HP && lowAt === null) lowAt = t;
        }
      const death = deaths.get(s).find((d) => d.game_time_s >= start && d.game_time_s <= end + 2);
      if (death || hp0 - minHp >= MIN_HP_DROP) significant = true;
      // escaped: got low, didn't die in the fight or the 10s after it
      const diedSoon = deaths.get(s).some((d) => d.game_time_s >= start && d.game_time_s <= end + 10);
      const p = bySlot.get(s);
      rows.push({
        slot: s,
        team: p.team,
        hero: p.hero_id,
        nw: netWorthAt(p.stats, start),
        hp0,
        minHp: death ? 0 : minHp,
        died: death ? 1 : 0,
        deathT: death ? death.game_time_s - start : null,
        ttk: death?.time_to_kill_s ?? null,
        killer: death?.killer_player_slot ?? null,
        low: lowAt !== null || death ? 1 : 0,
        escaped: lowAt !== null && !diedSoon ? 1 : 0,
        // movement types during the 5s after going low (escape tools), raw enum values
        escMove: lowAt !== null && !diedSoon ? pos.get(s).move.slice(lowAt, lowAt + 5) : undefined,
      });
    }
    if (significant) out.push({ start, dur: end - start, rows });
  }

  const dmg = damageBySource(mi);
  return {
    v: EXTRACT_VERSION,
    id: mi.match_id,
    badge: meta.average_badge ?? mi.average_badge ?? null,
    duration: mi.duration_s,
    players: players.map((p) => {
      const st = p.stats?.at(-1) ?? {};
      return {
        slot: p.player_slot,
        team: p.team,
        hero: p.hero_id,
        nw: p.net_worth,
        shotsHit: st.shots_hit ?? 0,
        shotsMissed: st.shots_missed ?? 0,
        heroHits: st.hero_bullets_hit ?? 0,
        heroCrits: st.hero_bullets_hit_crit ?? 0,
        damage: dmg.get(p.player_slot) ?? null,
      };
    }),
    fights: out,
  };
}
