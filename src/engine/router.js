'use strict';
// Auto mode: pick the model tier from task complexity, then the account with the best headroom for that tier.
const TIERS = {
  haiku: { id: 'claude-haiku-5-5', rank: 1, label: 'Haiku' },
  sonnet: { id: 'claude-sonnet-5-5', rank: 2, label: 'Sonnet' },
  opus: { id: 'claude-opus-5-5', rank: 3, label: 'Opus' },
  fable: { id: 'claude-fable-5-2', rank: 4, label: 'Fable' },
};
const ORDER = ['haiku', 'sonnet', 'opus', 'fable'];
// Every model the picker offers. Only the newest of each tier is offered. A chat set to one of these ids runs exactly that model (2026-12-21: names always carry the version).
const CATALOG = [
  { id: 'claude-fable-5-2', tier: 'fable', name: 'Fable 5.2' }, { id: 'claude-opus-5-5', tier: 'opus', name: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', tier: 'sonnet', name: 'Sonnet 5.5' }, { id: 'claude-haiku-5-5', tier: 'haiku', name: 'Haiku 5.5' },
  { id: 'claude-fable-5-1', tier: 'fable', name: 'Fable 5.1', old: true }, { id: 'claude-fable-5', tier: 'fable', name: 'Fable 5', old: true },
  { id: 'claude-opus-5', tier: 'opus', name: 'Opus 5', old: true }, { id: 'claude-opus-4-8', tier: 'opus', name: 'Opus 4.8', old: true },
  { id: 'claude-opus-4-7', tier: 'opus', name: 'Opus 4.7', old: true }, { id: 'claude-opus-4-6', tier: 'opus', name: 'Opus 4.6', old: true },
  { id: 'claude-sonnet-5', tier: 'sonnet', name: 'Sonnet 5', old: true }, { id: 'claude-sonnet-4-6', tier: 'sonnet', name: 'Sonnet 4.6', old: true },
  { id: 'claude-haiku-4-5', tier: 'haiku', name: 'Haiku 4.5', old: true },
];
for (const t of ORDER) { const c = CATALOG.find((m) => m.tier === t); TIERS[t].label = c.name; TIERS[t].id = c.id; }
// A model-box value ('auto', a tier, or an exact model id) -> the tier it routes as, and the exact model if one was picked.
// Replaced by engine/models.js whenever Anthropic's list changes: the newest of each family becomes its tier's model.
function setCatalog(list) {
  CATALOG.length = 0; for (const m of list) CATALOG.push(m);
  for (const t of ORDER) { const c = CATALOG.find((m) => m.tier === t && !m.old); if (c) { TIERS[t].label = c.name; TIERS[t].id = c.id; } }
}
const modeTier = (mode) => (!mode || mode === 'auto' || /^ext:/.test(mode) ? null : TIERS[mode] ? mode : (CATALOG.find((m) => m.id === mode) || {}).tier || null);
const modeModel = (mode) => (CATALOG.find((m) => m.id === mode) || {}).id || null;
// "claude-opus-5-5" -> "Opus 5.5" (also for ids not in the list).
function modelName(id) {
  if (!id) return '';
  const c = CATALOG.find((m) => m.id === id); if (c) return c.name;
  const m = /claude-(fable|opus|sonnet|haiku|mythos)-(\d+)(?:-(\d{1,2}))?(?![\d])/i.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}` : id;
}
const WEEK = 7 * 24 * 3600 * 1000;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const HARD = /\b(architect\w*|refactor\w*|redesign\w*|from scratch|entire|whole (app|codebase|project)|end[- ]to[- ]end|multi[- ]?(file|module|step)|security (review|audit)|migrat\w+|race condition|concurren\w+|performance|optimi[sz]e|design (system|doc)|build (me )?(the |an? )?(app|application|tool|platform|engine|system|pipeline)|implement (the )?(whole|full|complete)|consolidat\w+|orchestrat\w+|distributed|compiler|proof)\b/i;
const MID = /\b(implement|fix|add|write|create|update|change|bug|error|fails?|test|debug|build|install|integrate|support|feature|endpoint|component)\b/i;
const EASY = /\b(what is|what's|explain|rename|typo|summari[sz]e|format|list|commit message|translate|where is|how do i|define|convert|spell|rephrase|tl;?dr)\b/i;

function classify(prompt, ctx = {}) {
  const text = String(prompt || '');
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const reasons = [];
  let score = 18;
  if (words > 25) { score += 8; }
  if (words > 80) { score += 14; reasons.push('long brief'); }
  if (words > 200) { score += 14; }
  if (words > 400) { score += 8; }
  const reqs = (text.match(/^\s*(\d+[.)]|[-*•])\s+/gm) || []).length;
  if (reqs >= 3) { score += Math.min(18, reqs * 3); reasons.push(`${reqs} requirements`); }
  const code = (text.match(/```/g) || []).length / 2;
  if (code >= 1) { score += 6; reasons.push('code attached'); }
  const files = new Set(text.match(/[\w./\\-]+\.(js|ts|tsx|jsx|py|cs|cpp|h|rs|go|java|json|html|css|uasset|blend)\b/gi) || []).size;
  if (files >= 2) { score += Math.min(14, files * 4); reasons.push(`${files} files`); }
  if (HARD.test(text)) { score += 26; reasons.push('architecture/large change'); }
  else if (MID.test(text)) { score += 14; reasons.push('coding task'); }
  if (EASY.test(text) && words < 40 && !HARD.test(text)) { score -= 14; reasons.push('simple question'); }
  if (words <= 6 && !ctx.turns) score -= 6;
  score = clamp(Math.round(score), 0, 100);
  let tier = score < 24 ? 'haiku' : score < 54 ? 'sonnet' : score < 80 ? 'opus' : 'fable';
  // Mid-task follow-ups ("ok do it") inherit weight from the work already in flight.
  if (ctx.turns > 0 && TIERS[ctx.lastTier]) { // a turn of the local model ('local') has no tier: nothing to inherit
    const floor = Math.max(2, TIERS[ctx.lastTier].rank - 1);
    if (TIERS[tier].rank < floor && !(EASY.test(text) && words < 25)) { tier = ORDER[floor - 1]; reasons.push('continues earlier work'); }
  }
  if (!reasons.length) reasons.push('light task');
  return { tier, score, reasons };
}

// Headroom 0..100 for running `tier` on this account right now (min of every window that applies).
function headroom(acct, tier, now = Date.now()) {
  if (!acct.enabled) return { avail: 0, blocked: 'disabled' };
  if (!acct.signedIn || (acct.loginEnds && acct.loginEnds <= now)) return { avail: 0, blocked: 'signed out' };
  if (acct.cooldownUntil && acct.cooldownUntil > now) return { avail: 0, blocked: 'cooling down' };
  const u = acct.usage;
  if (!u || u.error) return { avail: 60, week: 60, hour: 60, pace: 50, unknown: true };
  const live = (w) => (w && (!w.resetsAt || w.resetsAt > now) ? w.pct : 0); // a window that has reset is empty
  const hour = 100 - live(u.five);
  const week = 100 - live(u.week);
  const scopedW = u.scoped && u.scoped[tier];
  const scoped = scopedW ? 100 - live(scopedW) : 100;
  const avail = Math.min(hour, week, scoped);
  return { avail, hour, week: Math.min(week, scoped), need: burnNeed(acct, null, now), finish: finishing(acct, now) };
}

const DAY = 24 * 3600e3;
const liveGrants = (u, now) => ((u.resets && u.resets.grants) || []).filter((g) => g.endsAt > now).flatMap((g) => Array(Math.max(1, g.left || 1)).fill(g.endsAt)).sort((a, b) => a - b);

// How fast (percent of a weekly limit per day) this account has to be used so that nothing expires unused. Quota is lost
// at every weekly reset, and a free reset is lost at its use-by date; each of them hands out another 100%. Everything
// handed out before such a date has to be used by then, so the need is the steepest of those demands.
function burnNeed(acct, tier, now = Date.now()) {
  const u = acct.usage;
  if (!u || u.error || !u.week || !u.week.resetsAt) return 15; // a plain week: 100% in 7 days
  const w = tier ? u.scoped && u.scoped[tier] : u.week;
  if (!w) return 0;
  let reset = w.resetsAt || u.week.resetsAt;
  let cum = 100 - (reset > now ? w.pct : 0);
  while (reset <= now) reset += WEEK;
  const grants = liveGrants(u, now);
  const ends = [reset, ...grants];
  if (grants.length && grants[grants.length - 1] > reset) ends.push(reset + WEEK);
  let need = 0;
  for (const t of ends.sort((a, b) => a - b)) { need = Math.max(need, cum / (Math.max(t - now, 1800e3) / DAY)); cum += 100; }
  return Math.min(150, need);
}

// Nearly used up, with a free reset waiting that is worth more than waiting for the weekly one: finish it, then reset.
function finishing(acct, now = Date.now()) {
  const u = acct.usage;
  if (!u || u.error || !u.week || !(u.week.resetsAt > now) || u.week.pct < 85) return false;
  const g = liveGrants(u, now)[0];
  return !!g && (u.week.resetsAt > g || u.week.resetsAt - now > DAY);
}

const LOW = 25; // percent left

function scoreAccount(acct, tier, running, now = Date.now()) {
  const h = headroom(acct, tier, now);
  if (h.blocked) return { score: -1000, ...h };
  if (h.avail <= 0) return { score: -500, ...h };
  // An account that is low is finished first, to 100%, the lowest one before the others; then the next one.
  // One chat at a time, and only for quota that expires for good (the week): sent there all together, and into a 5-hour
  // window that is nearly full, chats were cut off in the middle of their work again and again (2026-12-31: 15 sent, 11 cut off).
  if (!h.unknown && h.avail <= LOW) return h.hour > LOW && !running[acct.id] ? { score: 1000 - h.avail, ...h, low: true } : { score: h.avail - 100, ...h, near: true };
  // Otherwise quota that would expire first is used first. Chats already running count, so parallel work still spreads out.
  return { score: (h.need || 15) + 0.25 * h.hour - 12 * (running[acct.id] || 0), ...h };
}

// Returns the best {tier, account} honoring availability; downshifts the tier if nothing can take it.
function plan({ prompt, session, accounts, running = {}, forceTier = null, forceAccount = null, pinned = false, now = Date.now() }) {
  const ctx = { turns: session ? session.turns || 0 : 0, lastTier: session ? session.lastTier : null };
  const cls = forceTier ? { tier: forceTier, score: -1, reasons: ['model chosen manually'] } : classify(prompt, ctx);
  const reasons = [...cls.reasons];
  let tier = cls.tier;
  let lifted = false;
  const pool = forceAccount ? accounts.filter((a) => a.id === forceAccount) : accounts;
  let ranked = [];
  const done = (best, useTier, avail) => {
    const s = best.s;
    const why = s.unknown ? 'usage unknown' : `${Math.round(avail)}% headroom${pinned && avail < 6 ? ' (pinned)' : ''}`;
    const goal = s.finish ? ', finish it, then use its free reset' : s.low ? ', low: using it up first' : `, needs ${Math.round(s.need)}% a day so nothing expires`;
    reasons.push(`${best.a.label}: ${why}${s.unknown || pinned || forceAccount ? '' : goal}`);
    return { tier: useTier, baseTier: tier, model: TIERS[useTier].id, account: best.a, score: cls.score, reasons, avail, need: s.need, finish: s.finish, low: !!s.low, ranked: ranked.map((r) => ({ id: r.a.id, label: r.a.label, score: Math.round(r.s.score), avail: Math.round(r.s.avail || 0), need: Math.round(r.s.need || 0) })) };
  };
  for (;;) {
    ranked = pool.map((a) => ({ a, s: scoreAccount(a, tier, running, now) })).sort((x, y) => y.s.score - x.s.score);
    const best = ranked[0];
    const ok = best && !best.s.blocked && best.s.avail > 0;
    // Quota on this account would expire unused: real work gets the next stronger model, which also uses it faster.
    if (ok && !forceTier && !lifted && best.s.need >= 20 && (tier === 'sonnet' || tier === 'opus')) {
      lifted = true;
      const up = tier === 'sonnet' ? 'opus' : 'fable';
      const h = headroom(best.a, up, now);
      if (!h.blocked && h.avail >= 10 && (up !== 'fable' || burnNeed(best.a, 'fable', now) >= 20)) {
        reasons.push(`${TIERS[up].label}: quota to use up`);
        return done(best, up, h.avail);
      }
    }
    if (ok) return done(best, tier, best.s.avail);
    if (forceTier || TIERS[tier].rank === 1) {
      // Nothing has headroom: pick the least-bad account (one that is not cooling down / out if there is any) and let
      // the CLI report the limit.
      const any = ranked.find((r) => !r.s.blocked) || ranked.find((r) => r.a.enabled && r.a.signedIn) || ranked[0];
      if (!any) return null;
      reasons.push(`${any.a.label}: ${any.s.blocked || 'low headroom'}`);
      return { tier, model: TIERS[tier].id, account: any.a, score: cls.score, reasons, lowHeadroom: true, blocked: !!any.s.blocked, avail: any.s.avail || 0, ranked: [] };
    }
    const next = ORDER[TIERS[tier].rank - 2];
    reasons.push(`${TIERS[tier].label} quota low everywhere, using ${TIERS[next].label}`);
    tier = next;
  }
}

// Is route `alt` (another account) better than `cur` (the session's own)? Anything with real headroom is; otherwise an
// account that is not out beats one that is, and a little quota beats less.
function better(alt, cur, now = Date.now()) {
  if (!alt) return false;
  if (!alt.lowHeadroom) return true;
  if (alt.blocked) return false;
  if (!cur || cur.blocked || (cur.account && cur.account.cooldownUntil > now)) return true;
  return (alt.avail || 0) > (cur.avail || 0) + 2;
}

module.exports = { LOW, setCatalog, TIERS, ORDER, CATALOG, modeTier, modeModel, modelName, classify, headroom, burnNeed, finishing, scoreAccount, plan, better };
