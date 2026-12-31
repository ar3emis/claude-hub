'use strict';
// Real plan usage per account (5-hour session, weekly, per-model weekly) from the same endpoint Claude Code uses.
const fs = require('fs');
const path = require('path');
const claude = require('./claude');
const crypto = require('crypto');

function readCreds(acct) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(acct.configDir, '.credentials.json'), 'utf8'));
    return j.claudeAiOauth || null;
  } catch { return null; }
}

// A sign-in has a fixed life, counted from the day of signing in (about a month): renewing it does not move the end, and
// after it nothing but signing in again brings the account back. 0 = not known.
const loginEnds = (acct) => { const c = readCreds(acct); return (c && c.refreshTokenExpiresAt) || 0; };

const tierOf = (name) => {
  const n = String(name || '').toLowerCase();
  if (n.includes('fable')) return 'fable';
  if (n.includes('opus')) return 'opus';
  if (n.includes('sonnet')) return 'sonnet';
  if (n.includes('haiku')) return 'haiku';
  return n || 'other';
};

function parse(data) {
  const out = { five: null, week: null, scoped: {}, fetchedAt: Date.now() };
  const ts = (s) => (s ? Date.parse(s) : 0);
  for (const l of data.limits || []) {
    const pct = l.percent ?? l.percent_precise ?? 0; // the number the Claude app shows
    if (l.kind === 'session') out.five = { pct, resetsAt: ts(l.resets_at) };
    else if (l.kind === 'weekly_all') out.week = { pct, resetsAt: ts(l.resets_at) };
    else if (l.kind === 'weekly_scoped') out.scoped[tierOf(l.scope && l.scope.model && l.scope.model.display_name)] = { pct, resetsAt: ts(l.resets_at) };
  }
  if (!out.five && data.five_hour) out.five = { pct: data.five_hour.utilization_precise ?? data.five_hour.utilization ?? 0, resetsAt: ts(data.five_hour.resets_at) };
  if (!out.week && data.seven_day) out.week = { pct: data.seven_day.utilization_precise ?? data.seven_day.utilization ?? 0, resetsAt: ts(data.seven_day.resets_at) };
  for (const [k, key] of [['opus', 'seven_day_opus'], ['sonnet', 'seven_day_sonnet']]) {
    if (!out.scoped[k] && data[key]) out.scoped[k] = { pct: data[key].utilization_precise ?? data[key].utilization ?? 0, resetsAt: ts(data[key].resets_at) };
  }
  // Free limit resets ("banked resets"): grants the account can redeem, from the cedar_ember field.
  const ce = data.cedar_ember;
  if (ce && Array.isArray(ce.grants)) {
    const g = ce.grants.filter((x) => x && !x.paused && x.resets_left > 0 && x.usable_now && Date.parse(x.ends_at) > Date.now()).sort((p, q) => Date.parse(p.ends_at) - Date.parse(q.ends_at)); // closest expiry first
    if (g.length) out.resets = { atLimit: !!ce.at_limit, grants: g.map((x) => ({ id: x.id, label: x.label, left: x.resets_left, endsAt: Date.parse(x.ends_at), clears: x.clears || [], gives: x.gives_back_weekly })) };
  }
  // Offers (free resets, promo credits ...): the endpoint has many unnamed slots that are null today. Whatever one holds is kept,
  // shown on the account card, and its raw shape is written to offers.log so a real button can be built from it.
  const KNOWN = new Set(['cedar_ember', 'five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'limits', 'meter', 'extra_usage', 'spend', 'seven_day_breakdown', 'weekly_scoped_shares', 'member_dashboard_available', 'usage_credits_settings_path']);
  const offers = Object.entries(data).filter(([k, v]) => !KNOWN.has(k) && v != null && v !== false && !(typeof v === 'object' && !Object.keys(v).length));
  if (offers.length) {
    out.offers = offers.map(([k, v]) => ({ key: k, text: typeof v === 'string' ? v : (v && (v.message || v.title || v.description || v.label)) || '', raw: v })).slice(0, 4);
    try { const f = path.join(process.env.APPDATA || '', 'ClaudeHub', 'offers.log'); const line = JSON.stringify(offers); if (!fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes(line)) fs.appendFileSync(f, new Date().toISOString() + ' ' + line + '\n'); } catch {}
  }
  return out;
}

async function request(tok) {
  const res = await fetch('https://api.anthropic.com/api/oauth/usage?cedar_ember=1', {
    headers: {
      Authorization: `Bearer ${tok}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': 'claude-cli/2.1.302 (external, cli)', 'x-app': 'cli',
    },
    signal: AbortSignal.timeout(15000),
  });
  return res;
}

// The usage endpoint is rate limited per account (HTTP 429). Turns, subagents, delegations, limit events and the
// periodic refresh all ask for usage, so: at most one real request per account per MIN_GAP, a 429 backs off
// (Retry-After, else 2, 4, 8 … 30 min), and callers get the last good numbers (marked stale) in the meantime.
const MIN_GAP = 3 * 60 * 1000;
// A window whose reset time has passed since it was read: the numbers are known to be out of date.
const refilled = (u, at, now) => [u.five, u.week].some((w) => w && w.resetsAt > at && w.resetsAt <= now);
const cache = new Map(); // key -> { good, at, backoffUntil, backoffMs }
const inflight = new Map();
// noRefresh: a Claude turn is running on this account and renews the login itself; never renew in parallel.
function fetchUsage(acct, noRefresh = false, force = false) {
  const key = acct.configDir.toLowerCase();
  const c = cache.get(key) || {};
  const now = Date.now();
  const stale = (why) => (c.good ? Object.assign({}, c.good, { stale: why }) : { error: why, pending: true });
  if (c.backoffUntil > now) return Promise.resolve(stale(`quota check paused until ${new Date(c.backoffUntil).toLocaleTimeString()} (rate limited)`));
  if (!force && c.good && now - c.at < MIN_GAP && !(now - c.at > 30000 && refilled(c.good, c.at, now))) return Promise.resolve(c.good);
  if (!inflight.has(key)) {
    inflight.set(key, fetchUsageOnce(acct, noRefresh).then((u) => {
      const e = cache.get(key) || {};
      if (u && u.rateLimited) {
        e.backoffMs = Math.min((e.backoffMs || 60000) * 2, 30 * 60000);
        e.backoffUntil = Date.now() + Math.max(u.retryAfterMs || 0, e.backoffMs);
        cache.set(key, e);
        return e.good ? Object.assign({}, e.good, { stale: 'rate limited' }) : { error: `quota check rate limited, retrying at ${new Date(e.backoffUntil).toLocaleTimeString()}`, pending: true };
      }
      if (u && !u.error) { e.good = u; e.at = Date.now(); e.backoffMs = 0; e.backoffUntil = 0; cache.set(key, e); }
      else if (u && e.good && !u.authExpired && !/not signed in/.test(u.error)) return Object.assign({}, e.good, { stale: u.error });
      return u;
    }).finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

async function fetchUsageOnce(acct, noRefresh) {
  let c = readCreds(acct);
  if (!c || !c.accessToken) return { error: 'not signed in' };
  for (let attempt = 0; attempt < 2; attempt++) {
    // Renew ahead of expiry (10 min) so the quota never shows an auth error. Skipped while a turn runs on
    // this account: that turn's CLI renews by itself and refresh tokens are single-use.
    if (!noRefresh && c.expiresAt && c.expiresAt < Date.now() + 10 * 60000 && attempt === 0) {
      await claude.renew(acct);
      c = readCreds(acct) || c;
    }
    try {
      const res = await request(c.accessToken);
      if (res.status === 401) {
        if (noRefresh) return { error: 'renewing login…', pending: true };
        if (attempt === 0) { await claude.renew(acct); c = readCreds(acct) || c; continue; }
        return { error: 'Sign-in expired. Click Sign in to reconnect this account.', authExpired: true };
      }
      if (res.status === 429) {
        const ra = res.headers.get('retry-after');
        const ms = ra ? (/^\d+$/.test(ra) ? +ra * 1000 : Math.max(0, Date.parse(ra) - Date.now())) : 0;
        return { error: 'usage HTTP 429', rateLimited: true, retryAfterMs: ms || 0 };
      }
      if (!res.ok) return { error: `Quota service unavailable (${res.status}), retrying shortly` };
      return parse(await res.json());
    } catch (e) { return { error: String(e.message || e) }; }
  }
  return { error: 'Sign-in expired. Click Sign in to reconnect this account.', authExpired: true };
}

// Use a free reset (the user pressed the button). The same request Claude Code itself sends (read from the CLI, 2026-12-22):
// POST reset_rate_limits with the program, the grant and a request id, using the account's own login. No browser involved.
const RESET_SAYS = { already_used: 'This free reset was already used.', not_limited: 'This account is not at a limit, so Claude kept the reset for later.', cooldown: 'Claude asks to wait before using another reset.', ineligible: 'Claude says this account cannot use the reset.', unavailable: 'Claude could not reset right now. Try again in a minute.' };
async function redeemReset(acct) {
  let c = readCreds(acct); if (!c || !c.accessToken) return { error: 'not signed in' };
  if (c.expiresAt && c.expiresAt < Date.now() + 60000) { await claude.renew(acct); c = readCreds(acct) || c; }
  const H = { Authorization: 'Bearer ' + c.accessToken, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-cli/2.1.302 (external, cli)', 'x-app': 'cli', 'Content-Type': 'application/json' };
  const note = (m) => { try { fs.appendFileSync(path.join(require('./store').DIR, 'reset.log'), new Date().toISOString() + ' ' + acct.label + ' ' + m + '\n'); } catch {} };
  try {
    // The reset the button was showing is enough to redeem it. The usage check is rate limited (429) and an empty reply to
    // it was reported as "no free reset left" while the reset was there (2026-12-22).
    const known = ((acct.usage && acct.usage.resets && acct.usage.resets.grants) || []).filter((g) => g.left > 0 && g.endsAt > Date.now());
    let grantId = known[0] && known[0].id;
    const live = await request(c.accessToken).catch(() => null);
    if (live && live.ok) { // fresh data wins: it may have been used in the Claude app meanwhile
      const ce = ((await live.json().catch(() => ({}))) || {}).cedar_ember;
      if (ce && Array.isArray(ce.grants)) {
        const usable = ce.grants.filter((g) => !g.paused && g.resets_left > 0 && g.usable_now).sort((p, q) => Date.parse(p.ends_at) - Date.parse(q.ends_at));
        grantId = (usable.find((g) => g.id === ce.next_grant_id) || usable[0] || {}).id;
      }
    } else note('usage check ' + (live ? live.status : 'unreachable') + ', using the known grant ' + grantId);
    if (!grantId) { note('no usable grant'); cache.delete(acct.configDir.toLowerCase()); return { error: 'This account has no free reset left to use.' }; }
    const pr = await fetch('https://api.anthropic.com/api/oauth/profile', { headers: H, signal: AbortSignal.timeout(15000) });
    const prof = await pr.json().catch(() => ({}));
    const org = prof.organization && prof.organization.uuid;
    if (!org) { note('profile ' + pr.status); return { error: pr.status === 429 ? 'Claude is rate limiting this account right now. Try again in a minute.' : 'Could not read this account\'s profile. Sign in to it again.' }; }
    const res = await fetch('https://api.anthropic.com/api/organizations/' + org + '/reset_rate_limits', { method: 'POST', headers: H, body: JSON.stringify({ program: 'cedar_ember', grant_id: grantId, request_id: crypto.randomUUID() }), signal: AbortSignal.timeout(30000) });
    const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch {}
    note(grantId + ' -> ' + res.status + ' ' + text.slice(0, 300));
    cache.delete(acct.configDir.toLowerCase());
    if (res.ok && j && j.result === 'reset') return { ok: true };
    if (res.ok && j) return { error: (RESET_SAYS[j.result] || 'Claude did not reset.') + (j.reason ? ' (' + j.reason + ')' : '') };
    if (res.status === 429) return { error: 'Claude is rate limiting this account right now. Nothing was used; try again in a minute.' };
    return { error: 'Claude refused the reset (' + res.status + ').' };
  } catch (e) { note('error ' + e.message); return { error: String(e.message || e) }; }
}

module.exports = { loginEnds, fetchUsage, readCreds, parse, tierOf, redeemReset };
