/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · SUIVI DES POSITIONS VALIDÉES (mode manuel)
   ---------------------------------------------------------------------------
   Tu places les positions à la main chez ton broker. L'application :
   1) enregistre chaque signal validé (OUI sur Telegram, « Nouvelle position »,
      ou « Valider et suivre » depuis le journal) ;
   2) suit chaque position sur les bougies fermées reçues du flux Deriv
      (plus haut / plus bas de chaque période, donc aucun TP ou SL manqué entre
      deux minutes) ;
   3) clôture au niveau réellement touché (TP, SL ou break-even) et calcule le R ;
   4) fournit les statistiques par mois, statut de corrélation, source,
      confiance et instrument, ainsi qu'un export CSV.

   Règles prudentes :
   - Une bougie qui touche le stop et le TP : c'est le stop qui compte.
   - Une bougie qui déclenche l'entrée ne clôture jamais le trade la même bougie.
   - Un ordre non déclenché après 24 h est annulé (R = 0).
   - Une position non clôturée après 14 jours est clôturée au dernier cours (« délai »).
   - Les prix de suivi sont ceux du flux de données : corrige l'entrée et la sortie
     réelles dans le journal si ton broker a rempli différemment.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.SMC_TRACK) return;

  const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
  const SEL_TF = { h4h1: 'H1', h1m15: 'M15', h1m15m5: 'M5', h4h1m5: 'M5' };
  const PENDING_MAX_H = 24;            // ordre non déclenché : annulé
  const OPEN_MAX_D = 14;               // position non clôturée : délai dépassé
  const BE_STAGE1 = 0.3, BE_STAGE2 = 0.6;   // mêmes seuils que syncPrices()
  const EVERY_MS = 5 * 60e3;
  const MIN_SAMPLE = 30;
  const LABEL = { tp: 'TAKE PROFIT', be: 'BREAK EVEN', sl: 'STOP LOSS', cancel: 'NON DÉCLENCHÉE', timeout: 'DÉLAI DÉPASSÉ' };

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  const trades = () => load('smc_trades', []);
  const saveTrades = (l) => store('smc_trades', l);
  const dirOf = (t) => (t.direction === 'buy' ? 1 : -1);
  const num = (x) => (x === null || x === undefined || x === '' ? NaN : +x);
  const round3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
  const fmtNum = (x, dec) => (Number.isFinite(x) ? x.toFixed(dec).replace('.', ',') : '—');
  const csvNum = (x, dec) => (Number.isFinite(x) ? Number(x.toFixed(dec)).toString().replace('.', ',') : '');
  const fmtR = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + fmtNum(x, 2) + ' R' : '—');
  const pct = (x) => (Number.isFinite(x) ? Math.round(x) + ' %' : '—');
  const fmtP = (x) => (typeof fmt === 'function' ? fmt(x) : String(x));
  const baseTf = () => SEL_TF[(document.getElementById('mtf') || {}).value] || 'M15';
  const symName = (x) => (typeof window.symLabel === 'function' ? window.symLabel(x) : String(x));

  /* Risque initial : distance entrée → stop d'origine */
  function riskOf(t) {
    if (Number.isFinite(num(t.risk0)) && num(t.risk0) > 0) return num(t.risk0);
    return Math.abs(num(t.entry) - num(t.originalSl != null ? t.originalSl : t.sl));
  }

  /* R réalisé : gain ou perte rapporté au risque initial */
  function rOf(t) {
    if (t.result === 'cancel') return 0;
    const exit = num(t.exitPrice), r = riskOf(t);
    if (!Number.isFinite(exit) || !(r > 0)) return NaN;
    return ((exit - num(t.entry)) * dirOf(t)) / r;
  }

  /* Relecture pure d'une position sur des bougies FERMÉES, triées, à partir de son état courant.
     fresh : les bougies vont jusqu'à maintenant (sinon on ne prononce ni annulation ni délai). */
  function simulate(t, bars, nowSec, dur, fresh) {
    const d = dirOf(t), entry = num(t.entry), tp = num(t.tp), risk = riskOf(t);
    const st = {
      status: t.status, entry, sl: num(t.sl), beStage: +t.beStage || 0,
      fillTime: t.fillTime || null, trackedTo: +t.trackedTo || 0, close: null, lastClose: NaN,
    };
    for (const b of bars) {
      if (b.time <= st.trackedTo) continue;
      st.lastClose = +b.close;
      if (st.status === 'pending') {
        const touched = d > 0 ? b.low <= entry : b.high >= entry;
        st.trackedTo = b.time;
        if (!touched) continue;
        st.status = 'open';
        st.fillTime = b.time * 1000;
        const stopHit = d > 0 ? b.low <= st.sl : b.high >= st.sl;   // prudence : seul le stop compte sur la bougie d'entrée
        if (stopHit) { st.close = { result: st.beStage >= 2 ? 'be' : 'sl', exit: st.sl, at: b.time * 1000 }; break; }
        continue;
      }
      const stopHit = d > 0 ? b.low <= st.sl : b.high >= st.sl;
      const tpHit = d > 0 ? b.high >= tp : b.low <= tp;
      st.trackedTo = b.time;
      if (stopHit) { st.close = { result: st.beStage >= 2 ? 'be' : 'sl', exit: st.sl, at: b.time * 1000 }; break; }
      if (tpHit) { st.close = { result: 'tp', exit: tp, at: b.time * 1000 }; break; }
      if (risk > 0 && Number.isFinite(tp)) {
        const best = d > 0 ? b.high : b.low;
        const up = Math.abs(tp - entry);
        const prog = up > 0 ? ((best - entry) * d) / up : 0;
        if (prog >= BE_STAGE1 && st.beStage < 1) { st.beStage = 1; st.sl = entry - d * 0.5 * risk; }
        if (prog >= BE_STAGE2 && st.beStage < 2) { st.beStage = 2; st.sl = entry; }
      }
    }
    const ageSec = nowSec - num(t.openedAt) / 1000;
    if (!st.close && fresh) {
      if (st.status === 'pending' && ageSec > PENDING_MAX_H * 3600) {
        st.close = { result: 'cancel', exit: entry, at: nowSec * 1000 };
      } else if (st.status === 'open' && ageSec > OPEN_MAX_D * 86400 && Number.isFinite(st.lastClose)) {
        st.close = { result: 'timeout', exit: st.lastClose, at: nowSec * 1000 };
      }
    }
    return st;
  }

  /* Clôture d'une position : idempotente, notifie, calcule le R */
  function finalize(id, result, exit, why) {
    const list = trades(), i = list.findIndex((x) => x.id === id);
    if (i < 0) return false;
    const t = list[i];
    if (t.status !== 'open' && t.status !== 'pending') return false;   // déjà clôturée : sans effet
    const price = result === 'cancel' ? num(t.entry) : num(exit);
    if (!Number.isFinite(price)) return false;
    const pnl = typeof pnlOf === 'function' ? pnlOf(t, price) : { pips: 0, dollars: 0 };
    const R = result === 'cancel' ? 0 : rOf(Object.assign({}, t, { exitPrice: price, result }));
    Object.assign(t, { status: 'closed', closedAt: Date.now(), exitPrice: price, result, pnl, R: round3(R), closeWhy: why || '' });
    saveTrades(list);
    notifyTg('*Position fermée (suivi)*\n' + symName(t.instrument) + ' · ' + (dirOf(t) > 0 ? 'achat' : 'vente') + ' · ' +
      (LABEL[result] || result) + '\nSortie : `' + fmtP(price) + '`\nR : *' + fmtR(R) + '*');
    if (typeof notify === 'function') { try { notify('Position fermée', symName(t.instrument) + ' — ' + (LABEL[result] || result) + ' — ' + fmtR(R)); } catch (e) { } }
    rerender();
    return true;
  }

  function notifyTg(text) {
    if (typeof tgSend === 'function') { try { Promise.resolve(tgSend(text)).catch(() => { }); } catch (e) { } }
  }

  function rerender() {
    if (typeof renderJournal === 'function') { try { renderJournal(); } catch (e) { } }
    if (typeof renderStats === 'function') { try { renderStats(); } catch (e) { } }
    renderCard();
  }

  /* Applique la relecture au journal, sans écraser une modification faite entre-temps */
  function apply(id, t0, s) {
    const list = trades(), i = list.findIndex((x) => x.id === id);
    if (i < 0) return 'absent';
    const cur = list[i];
    if (cur.status !== t0.status) return 'modifié';
    const changed = s.status !== cur.status || s.sl !== num(cur.sl) ||
      s.beStage !== (+cur.beStage || 0) || s.trackedTo !== (+cur.trackedTo || 0);
    if (changed) {
      if (s.sl !== num(cur.sl) && cur.originalSl == null) cur.originalSl = num(cur.sl);
      cur.status = s.status; cur.sl = s.sl; cur.beStage = s.beStage; cur.beMoved = s.beStage >= 2;
      cur.fillTime = s.fillTime; cur.trackedTo = s.trackedTo;
      saveTrades(list);
    }
    if (t0.status === 'pending' && s.status === 'open') {
      notifyTg('▶️ *Position déclenchée (suivi)*\n' + t0.instrument + ' · ' + (dirOf(t0) > 0 ? 'achat' : 'vente') +
        ' · entrée `' + fmtP(num(t0.entry)) + '`');
    }
    if (s.close) return finalize(id, s.close.result, s.close.exit, 'suivi') ? 'clôturé' : 'inchangé';
    return changed ? 'mis à jour' : 'inchangé';
  }

  /* Suivi d'UNE position sur les bougies reçues. Lève une erreur si les bougies sont indisponibles. */
  async function trackOne(id) {
    const t0 = trades().find((x) => x.id === id);
    if (!t0 || t0.mtOrder || (t0.status !== 'pending' && t0.status !== 'open') || !t0.instrument) return 'ignoré';
    const tf = TF_SEC[t0.tf] ? t0.tf : 'M15', dur = TF_SEC[tf];
    const nowSec = Math.floor(Date.now() / 1000);
    const from = Math.max(Math.ceil(num(t0.openedAt) / 1000 / dur) * dur, +t0.trackedTo || 0);
    const count = Math.min(1000, Math.max(30, Math.ceil((nowSec - from) / dur) + 5));
    const raw = await getCandles(t0.instrument, tf, count);
    const all = (Array.isArray(raw) ? raw : [])
      .filter((b) => b && [b.time, b.high, b.low, b.close].every((v) => Number.isFinite(+v)))
      .map((b) => ({ time: +b.time, high: +b.high, low: +b.low, close: +b.close }))
      .sort((a, b) => a.time - b.time);
    const closed = all.filter((b) => b.time + dur <= nowSec);
    const fresh = closed.length > 0 && closed[closed.length - 1].time + 2 * dur >= nowSec;
    const bars = closed.filter((b) => b.time >= from);
    return apply(id, t0, simulate(t0, bars, nowSec, dur, fresh));
  }

  let running = false, lastErrors = [], lastRun = 0;
  async function trackAll() {
    if (running) return { ran: false };
    running = true;
    const out = { ok: 0, errors: [] };
    try {
      const ids = trades().filter((t) => (t.status === 'pending' || t.status === 'open') && !t.mtOrder && t.instrument).map((t) => t.id);
      for (const id of ids) {
        try { await trackOne(id); out.ok++; }
        catch (e) { out.errors.push((e && e.message) || String(e)); }
      }
    } finally {
      running = false;
      lastRun = Date.now();
      lastErrors = out.errors;
      renderCard();
    }
    return out;
  }

  /* Taille indicative : même risque que la configuration, sur le capital de référence */
  function sizeFor(sym, en, sl) {
    const cap = +load('smc_paper_cap', 1000) || 1000;
    const rk = +((load('smc_risk', { risk: 1 }) || {}).risk) || 1;
    const dist = Math.abs(en - sl) * (typeof contractSize === 'function' ? contractSize(sym) : 1);
    return dist > 0 ? Math.max(0.01, Math.floor((cap * rk) / 100 / dist * 100) / 100) : 0.01;
  }

  /* Enregistre une position validée. Un signal déjà journalisé devient la position (pas de doublon). */
  function recordFromSignal(s, source, corr) {
    const list = trades();
    const dir = s.signal === 'ACHAT' ? 'buy' : 'sell';
    const en = num(s.en), sl = num(s.sl), tp = num(s.tp);
    // Garde ultime contre les doublons : aucun chemin, y compris appel direct
    // d'un style ou d'une intégration, ne doit créer une nouvelle position
    // tant qu'une position/ordre existe sur le même instrument.
    const active = list.find((x) => (x.status === 'pending' || x.status === 'open')
      && x.instrument === s.sym);
    if (active) return null;
    const idx = list.findIndex((x) => x.status === 'signal' && x.instrument === s.sym && x.direction === dir &&
      Math.abs(num(x.entry) - en) < 1e-9 && Date.now() - num(x.openedAt) < 48 * 3600e3);
    const fields = {
      instrument: s.sym, direction: dir, entry: en, sl, tp, sl0: sl, risk0: Math.abs(en - sl),
      size: String(sizeFor(s.sym, en, sl)), capital: +load('smc_paper_cap', 1000) || 1000,
      risk: +((load('smc_risk', { risk: 1 }) || {}).risk) || 1,
      status: 'pending', beMoved: false, openedAt: Date.now(), tf: baseTf(),
      style: (window.SMC_JOURNAL && typeof window.SMC_JOURNAL.typeOf === 'function') ? window.SMC_JOURNAL.typeOf(s) : (s.style || null),
      source: source || 'manuel', conf: s.conf, rr: s.rr,
      corr: corr || (idx >= 0 ? list[idx].corr : null) || null,
      reason: 'position validée · suivi',
    };
    if (idx >= 0) { Object.assign(list[idx], fields); saveTrades(list); rerender(); return list[idx]; }
    const row = Object.assign({ id: Date.now() + Math.random() }, fields);
    list.unshift(row);
    saveTrades(list);
    rerender();
    return row;
  }

  /* Prix d'entrée réel : valide un ordre en attente (ouvert à ce prix) ou corrige une position */
  function setEntry(id, price) {
    const list = trades(), i = list.findIndex((x) => x.id === id);
    if (i < 0) return 'introuvable';
    const t = list[i], p = num(price);
    if (!(p > 0)) return 'prix invalide';
    if (t.status !== 'pending' && t.status !== 'open') return 'position déjà clôturée';
    const sl = num(t.sl), tp = num(t.tp), d = dirOf(t);
    if (!(d > 0 ? sl < p && p < tp : tp < p && p < sl)) return 'entrée incohérente avec le stop et le TP';
    const wasPending = t.status === 'pending';
    t.entry = p;
    t.risk0 = Math.abs(p - num(t.sl0 != null ? t.sl0 : t.sl));
    if (wasPending) { t.status = 'open'; t.fillTime = Date.now(); t.trackedTo = Math.floor(Date.now() / 1000); }
    saveTrades(list);
    rerender();
    return 'ok';
  }

  /* Clôture manuelle au prix réel (ou au niveau si prix omis) */
  function closeByUser(id, result, price) {
    if (result === 'cancel') return finalize(id, 'cancel', null, 'manuel') ? 'ok' : 'impossible';
    const p = num(price);
    const list = trades(), t = list.find((x) => x.id === id);
    const level = t ? (result === 'tp' ? num(t.tp) : num(t.sl)) : NaN;
    const exit = Number.isFinite(p) && p > 0 ? p : level;
    return finalize(id, result, exit, 'manuel') ? 'ok' : 'impossible';
  }

  /* Statistiques d'une liste de positions */
  const monthKey = (ms) => (Number.isFinite(+ms) && +ms > 0 ? new Date(+ms).toISOString().slice(0, 7) : 'n/a');
  function confBucket(c) {
    if (!Number.isFinite(+c)) return 'n/a';
    if (c < 60) return '< 60 %';
    if (c < 70) return '60–69 %';
    if (c < 80) return '70–79 %';
    return '80 % et plus';
  }
  function group(rs, keyFn) {
    const out = {};
    for (const x of rs) {
      const k = String(keyFn(x));
      const g = out[k] || (out[k] = { n: 0, wins: 0, sumR: 0, avgR: 0, winrate: 0 });
      g.n++; g.sumR += x.R; if (x.R > 0) g.wins++;
    }
    for (const g of Object.values(out)) { g.avgR = g.sumR / g.n; g.winrate = (g.wins / g.n) * 100; }
    return out;
  }

  function report(list) {
    const rs = list.filter((t) => t.status === 'closed' && t.result !== 'cancel')
      .map((t) => ({ t, R: Number.isFinite(t.R) ? t.R : rOf(t) }))
      .filter((x) => Number.isFinite(x.R));
    const wins = rs.filter((x) => x.R > 0), losses = rs.filter((x) => x.R < 0);
    const sum = (a) => a.reduce((s, x) => s + x.R, 0);
    const totalR = sum(rs), grossLoss = -sum(losses);
    const pf = grossLoss > 0 ? sum(wins) / grossLoss : (wins.length ? Infinity : 0);
    return {
      open: list.filter((t) => t.status === 'open').length,
      pending: list.filter((t) => t.status === 'pending').length,
      closed: rs.length, wins: wins.length, losses: losses.length, be: rs.length - wins.length - losses.length,
      winrate: rs.length ? (wins.length / rs.length) * 100 : 0,
      totalR, avgR: rs.length ? totalR / rs.length : 0, profitFactor: pf,
      enoughData: rs.length >= MIN_SAMPLE,
      byMonth: group(rs, (x) => monthKey(x.t.closedAt)),
      byCorr: group(rs, (x) => (x.t.corr && x.t.corr.status) || 'non renseigné'),
      bySource: group(rs, (x) => x.t.source || 'manuel'),
      byConf: group(rs, (x) => confBucket(x.t.conf)),
      byInstrument: group(rs, (x) => x.t.instrument),
    };
  }

  function textReport(rep) {
    if (!rep.closed) {
      return 'Aucune position clôturée pour l’instant.' +
        (rep.open || rep.pending ? ' (' + rep.open + ' ouverte(s), ' + rep.pending + ' en attente)' : '');
    }
    const L = [];
    L.push('Clôturées : ' + rep.closed + ' · gagnantes ' + rep.wins + ' (' + pct(rep.winrate) + ') · perdantes ' + rep.losses + ' · BE ' + rep.be);
    L.push('R total : ' + fmtR(rep.totalR) + ' · R moyen : ' + fmtR(rep.avgR) + ' · facteur de profit : ' +
      (Number.isFinite(rep.profitFactor) ? fmtNum(rep.profitFactor, 2) : '∞'));
    L.push('Ouvertes : ' + rep.open + ' · en attente : ' + rep.pending);
    if (!rep.enoughData) L.push('Moins de 30 positions clôturées : pas encore de conclusion sur la stratégie.');
    L.push('');
    L.push('Évolution par mois (n · gagnantes · R du mois · R cumulé)');
    let cum = 0;
    for (const k of Object.keys(rep.byMonth).sort()) {
      const g = rep.byMonth[k]; cum += g.sumR;
      L.push(k + ' · ' + g.n + ' · ' + pct(g.winrate) + ' · ' + fmtR(g.sumR) + ' · cumul ' + fmtR(cum));
    }
    const block = (title, obj) => {
      L.push(''); L.push(title);
      for (const k of Object.keys(obj).sort()) {
        const g = obj[k];
        L.push((title === 'Par instrument' ? symName(k) : k) + ' · ' + g.n + ' · ' + pct(g.winrate) + ' · R moyen ' + fmtR(g.avgR));
      }
    };
    block('Par statut de corrélation', rep.byCorr);
    block('Par source', rep.bySource);
    block('Par confiance', rep.byConf);
    block('Par instrument', rep.byInstrument);
    return L.join('\n');
  }

  /* Export CSV (séparateur « ; », décimales à la française, UTF-8 avec BOM pour Excel) */
  const CSV_COLS = ['id', 'instrument', 'direction', 'source', 'statut', 'resultat', 'tf', 'ouverte_le', 'declenchee_le',
    'cloturee_le', 'entree', 'stop_initial', 'stop', 'tp', 'sortie', 'R', 'confiance', 'rr', 'correlation', 'taille_estimee',
    'capital', 'risque_pct', 'motif_cloture'];
  function csv(list) {
    const iso = (ms) => (Number.isFinite(+ms) && +ms > 0 ? new Date(+ms).toISOString() : '');
    const n = (x, dec) => (x !== '' && x !== null && x !== undefined ? csvNum(+x, dec === undefined ? 5 : dec) : '');
    const q = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const rows = list.filter((t) => t.instrument && (t.status === 'open' || t.status === 'pending' || t.status === 'closed'));
    const lines = [CSV_COLS.join(';')];
    for (const t of rows) {
      const R = t.status === 'closed' ? (Number.isFinite(t.R) ? t.R : rOf(t)) : NaN;
      const sl0 = t.sl0 != null ? t.sl0 : (t.originalSl != null ? t.originalSl : t.sl);
      const vals = [t.id, t.instrument, dirOf(t) > 0 ? 'achat' : 'vente', t.source || 'manuel', t.status, t.result || '',
        t.tf || '', iso(t.openedAt), iso(t.fillTime), iso(t.closedAt), n(t.entry), n(sl0), n(t.sl), n(t.tp), n(t.exitPrice),
        n(R, 2), t.conf == null ? '' : t.conf, n(t.rr, 2), t.corr ? t.corr.status : '', t.size == null ? '' : t.size,
        t.capital == null ? '' : t.capital, t.risk == null ? '' : t.risk, t.closeWhy || ''];
      lines.push(vals.map(q).join(';'));
    }
    return '\ufeff' + lines.join('\r\n');
  }

  function downloadCsv() {
    const blob = new Blob([csv(trades())], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'smc-positions-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }

  /* ── Carte du journal ─────────────────────────────────────────────────── */
  function openable() {
    return trades().filter((t) => (t.status === 'open' || t.status === 'pending') && !t.mtOrder && t.instrument);
  }

  function buildCard() {
    if (document.getElementById('track-card')) return true;
    const panel = document.getElementById('p-journal');
    if (!panel) return false;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'track-card';
    card.innerHTML = '<h2>Suivi des positions validées</h2>' +
      '<p class="hint" id="track-summary"></p>' +
      '<div class="acts"><button class="btn" id="track-run">🔄 Actualiser le suivi</button>' +
      '<button class="btn" id="track-csv">⬇️ Exporter CSV</button></div>' +
      '<pre class="hint" id="track-report" style="white-space:pre-wrap;font-size:12px;margin-top:8px"></pre>' +
      '<details style="margin-top:8px"><summary>Corriger une position (prix réel)</summary>' +
      '<div class="grid3" style="margin-top:8px">' +
      '<div class="field"><label for="track-sel">Position</label><select id="track-sel"></select></div>' +
      '<div class="field"><label for="track-price">Prix</label><input id="track-price" type="number" step="any"></div>' +
      '<div class="field"><label for="track-res">Clôture</label><select id="track-res">' +
      '<option value="">— (entrée seulement)</option><option value="tp">TP atteint</option><option value="sl">SL touché</option>' +
      '<option value="be">Break-even</option><option value="cancel">Non déclenchée</option></select></div></div>' +
      '<div class="acts"><button class="btn" id="track-entry">Définir l’entrée réelle</button>' +
      '<button class="btn bad" id="track-close">Clôturer</button></div></details>';
    panel.insertBefore(card, panel.children[1] || null);
    const on = (id, fn) => { const e = document.getElementById(id); if (e) e.onclick = fn; };
    on('track-run', () => { trackAll(); });
    on('track-csv', downloadCsv);
    on('track-entry', () => {
      const id = document.getElementById('track-sel').value, p = document.getElementById('track-price').value;
      const r = setEntry(id, p);
      if (typeof toast === 'function') toast(r === 'ok' ? 'Entrée enregistrée ✓' : 'Entrée : ' + r, r === 'ok' ? 'ok' : 'warn', 4000);
    });
    on('track-close', () => {
      const id = document.getElementById('track-sel').value;
      const res = document.getElementById('track-res').value, p = document.getElementById('track-price').value;
      if (!res) { if (typeof toast === 'function') toast('Choisis la clôture (TP, SL, BE ou non déclenchée)', 'warn'); return; }
      const r = closeByUser(id, res, p);
      if (typeof toast === 'function') toast(r === 'ok' ? 'Position clôturée ✓' : 'Clôture : ' + r, r === 'ok' ? 'ok' : 'warn', 4000);
    });
    renderCard();
    return true;
  }

  function renderCard() {
    const sum = document.getElementById('track-summary');
    if (!sum) return;
    const list = trades();
    const rep = report(list);
    const sel = document.getElementById('track-sel');
    if (sel) {
      const keep = sel.value;
      sel.textContent = '';
      for (const t of openable()) {
        const o = document.createElement('option');
        o.value = String(t.id);
        o.textContent = symName(t.instrument) + ' · ' + (dirOf(t) > 0 ? 'achat' : 'vente') + ' · ' + t.status + ' · ' + fmtP(num(t.entry));
        sel.appendChild(o);
      }
      if (keep) sel.value = keep;
    }
    sum.textContent = 'Ouvertes : ' + rep.open + ' · en attente : ' + rep.pending + ' · clôturées : ' + rep.closed +
      (lastRun ? ' · dernier suivi : ' + new Date(lastRun).toLocaleTimeString('fr-FR') : ' · suivi pas encore lancé') +
      (running ? ' · suivi en cours…' : '');
    const box = document.getElementById('track-report');
    if (box) {
      box.textContent = textReport(rep) + (lastErrors.length ? '\n\nBougies indisponibles : ' + lastErrors.join(' ; ') : '');
    }
  }

  /* ── Intégrations avec l'index (sans modifier son code) ───────────────── */

  /* OUI sur Telegram : la position est enregistrée pour suivi, sans aucun ordre automatique */
  const legacyAskRisk = window.tgAskRiskMode;
  window.tgAskRiskMode = async function (st) {
    if (typeof legacyAskRisk === 'function') {
      return legacyAskRisk.apply(this, arguments);
    }
    const s = st.signal;
    const row = recordFromSignal(s, 'telegram', null);
    st.stage = 'done';
    st.recordedId = row.id;
    if (typeof tgSaveState === 'function') tgSaveState(st.id, st);
    const side = s.signal === 'ACHAT' ? 'achat' : 'vente';
    notifyTg('✅ *Position validée et suivie*\n' + s.sym + ' · ' + side + '\nEntrée `' + fmtP(num(s.en)) + '` · SL `' +
      fmtP(num(s.sl)) + '` · TP `' + fmtP(num(s.tp)) + '`\nPlace-la à la main chez ton broker. Si tu entres au marché, corrige le prix réel dans le journal. Le résultat te sera envoyé ici.');
  };

  /* Bouton des signaux non tradés : « Valider et suivre » (prise de position manuelle) */
  const legacyJSend = window.jSendSignal;
  window.jSendSignal = function (id) {
    if (typeof legacyJSend === 'function') return legacyJSend.apply(this, arguments);
    const list = trades(), i = list.findIndex((x) => String(x.id) === String(id));
    if (i < 0 || list[i].status !== 'signal') { if (typeof toast === 'function') toast('Signal introuvable', 'warn'); return; }
    const t = list[i];
    recordFromSignal({ sym: t.instrument, signal: t.direction === 'buy' ? 'ACHAT' : 'VENTE', en: t.entry, sl: t.sl, tp: t.tp, conf: t.conf, rr: t.rr }, t.source || 'journal', t.corr || null);
    if (typeof toast === 'function') toast('Position validée et suivie ✓', 'ok', 3000);
  };

  /* Clôture par la logique de prix (syncPrices) : sortie au niveau touché, jamais deux fois */
  const legacyClose = window.closeTrade;
  window.closeTrade = function (id, result, price) {
    const t = trades().find((x) => x.id === id);
    if (!t || typeof legacyClose !== 'function') {
      return typeof legacyClose === 'function' ? legacyClose.apply(this, arguments) : undefined;
    }
    const exit = result === 'tp' ? num(t.tp) : (result === 'sl' || result === 'be') ? num(t.sl) : num(price);
    return finalize(id, result, exit, 'live');
  };

  /* Libellés du journal (prise de position manuelle) */
  function relabel() {
    if (typeof document.querySelectorAll !== 'function') return;
    document.querySelectorAll('button[onclick^="jSendSignal"]').forEach((b) => { b.textContent = '✅ Valider et suivre'; });
    const pl = document.getElementById('pending-list');
    const h = pl && pl.parentElement ? pl.parentElement.querySelector('h2') : null;
    if (h && h.firstChild && h.firstChild.nodeType === 3) h.firstChild.textContent = 'Positions en attente de déclenchement ';
  }
  const legacyRender = window.renderJournal;
  window.renderJournal = function () {
    const r = typeof legacyRender === 'function' ? legacyRender.apply(this, arguments) : undefined;
    relabel();
    if (window.SMC_SYMBOLS) window.SMC_SYMBOLS.relabelTradeSpans(document);
    return r;
  };

  /* Démarrage */
  function boot() {
    if (buildCard()) { relabel(); return; }
    let tries = 0;
    const t = setInterval(() => { if (buildCard() || ++tries > 40) clearInterval(t); }, 250);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setInterval(() => { if (document.visibilityState !== 'hidden') trackAll(); }, EVERY_MS);
  setTimeout(() => { trackAll(); }, 10000);

  window.SMC_TRACK = {
    TF_SEC, PENDING_MAX_H, OPEN_MAX_D, BE_STAGE1, BE_STAGE2, MIN_SAMPLE,
    riskOf, rOf, simulate, finalize, trackOne, trackAll, recordFromSignal, setEntry, closeByUser,
    report, textReport, csv, confBucket, monthKey, renderCard,
  };
  console.info('[SMC] suivi des positions validées actif (mode manuel)');
})();
