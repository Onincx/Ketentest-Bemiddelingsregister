// ============================================================
// PLANNING — gedeelde hulpfuncties (scenarioscherm, dashboard, planningpagina)
//
// De planning staat in de tabel scenario_planning (zie sql/planning-setup.sql):
// per scenario een startdatum (maandag t/m vrijdag), een dagdeel
// (0 = ochtend, 1 = middag) en het aantal dagdelen. Intern rekenen we met
// "slots": 10 per week (ma ochtend = 0 … vr middag = 9), geteld vanaf de
// maandag van de eerste geplande week.
//
// Deze functies lezen alleen; wijzigen gebeurt uitsluitend op planning.html.
// ============================================================
const PLAN_DAGNAMEN = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
const PLAN_MAANDEN = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const PLAN_STATUS_TXT = { afgerond: 'afgerond', bezig: 'bezig', nu: 'aan de beurt', achter: 'loopt achter', gepland: 'gepland' };
const PLAN_STATUS_KLEUR = { afgerond: ['#bbf7d0', '#166534'], bezig: ['#bfdbfe', '#1e3a8a'], nu: ['#fde68a', '#92400e'], achter: ['#fecaca', '#991b1b'], gepland: ['#f3f4f6', '#374151'] };

function planParseDatum(str) { const [y, m, d] = String(str).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
function planMaandagVan(dt) { const x = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function planDagVerschil(a, b) { return Math.round((Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 86400000); }

// Haalt de planning van een ketentest op. Geeft null terug als er geen planning is
// (of als de tabel nog niet bestaat), zodat pagina's er dan gewoon omheen werken.
async function planningLaad(ketentestId, proefDatum) {
  try {
    const { data, error } = await sb.from('scenario_planning').select('*').eq('ketentest_id', ketentestId);
    if (error || !data || !data.length) return null;
    const eerste = data.map(r => planParseDatum(r.start_datum)).sort((a, b) => a - b)[0];
    const ctx = { basis: planMaandagVan(eerste), rijen: {}, proef: proefDatum || null };
    data.forEach(r => { ctx.rijen[r.scenario_id] = r; });
    ctx.nuIdx = planNuIdx(ctx);
    return ctx;
  } catch (e) { return null; }
}
function planSlotVan(ctx, datum, dagdeel) {
  const dt = typeof datum === 'string' ? planParseDatum(datum) : datum;
  const dow = (dt.getDay() + 6) % 7;
  if (dow > 4) return null;
  return Math.floor(planDagVerschil(planMaandagVan(dt), ctx.basis) / 7) * 10 + dow * 2 + dagdeel;
}
function planSlotNaarDatum(ctx, idx) {
  const wk = Math.floor(idx / 10), r = ((idx % 10) + 10) % 10;
  return { dt: new Date(ctx.basis.getFullYear(), ctx.basis.getMonth(), ctx.basis.getDate() + wk * 7 + Math.floor(r / 2)), dagdeel: r % 2 };
}
function planFmtDatumKort(dt) { return PLAN_DAGNAMEN[dt.getDay()] + ' ' + dt.getDate() + ' ' + PLAN_MAANDEN[dt.getMonth()]; }
function planFmtSlot(ctx, idx) { const s = planSlotNaarDatum(ctx, idx); return planFmtDatumKort(s.dt) + ' ' + (s.dagdeel === 0 ? 'ochtend' : 'middag'); }
// Compacte tekst voor het gepland moment: "ma 1 mrt hele dag", "di 2 mrt middag" of "ma 1 mrt middag – di 2 mrt ochtend".
function planBereik(ctx, s0, s1) {
  if (s1 <= s0) return planFmtSlot(ctx, s0);
  const a = planSlotNaarDatum(ctx, s0), b = planSlotNaarDatum(ctx, s1);
  if (a.dt.getTime() === b.dt.getTime()) return planFmtDatumKort(a.dt) + (a.dagdeel === 0 && b.dagdeel === 1 ? ' hele dag' : '');
  return planFmtSlot(ctx, s0) + ' – ' + planFmtSlot(ctx, s1);
}
function planNuIdx(ctx) {
  const nu = ctx.proef ? new Date(ctx.proef.getFullYear(), ctx.proef.getMonth(), ctx.proef.getDate(), 9, 0) : new Date();
  const dow = (nu.getDay() + 6) % 7;
  const wk = Math.floor(planDagVerschil(planMaandagVan(nu), ctx.basis) / 7);
  if (dow > 4) return (wk + 1) * 10 - 0.5;            // weekend: tussen vrijdag en maandag
  return wk * 10 + dow * 2 + ((nu.getHours() + nu.getMinutes() / 60) < 12.5 ? 0 : 1);
}

// Eén scenario: slots, voortgang en status. 'stats' = { totaal, klaar, begonnen } (activiteiten).
function planningInfo(ctx, scenarioId, stats) {
  const r = ctx && ctx.rijen[scenarioId];
  if (!r) return null;
  const s0 = planSlotVan(ctx, r.start_datum, r.start_dagdeel);
  const duur = r.aantal_dagdelen, s1 = s0 + duur - 1;
  let status;
  if (stats.totaal > 0 && stats.klaar === stats.totaal) status = 'afgerond';
  else if (s1 < ctx.nuIdx) status = 'achter';
  else if (stats.begonnen > 0) status = 'bezig';
  else if (s0 <= ctx.nuIdx) status = 'nu';
  else status = 'gepland';
  return { id: scenarioId, rij: r, s0, s1, duur, status, volgtOp: r.volgt_op_scenario_id,
    bereik: planBereik(ctx, s0, s1) };
}
// Telt de activiteiten van een scenario; resultaten als map activity_id -> 'ok' | 'nok' | 'skip' | 'open'
function planningStats(scenarioId, activiteiten, resultaatPerActiviteit) {
  const acts = activiteiten.filter(a => a.scenario_id === scenarioId);
  return {
    totaal: acts.length,
    klaar: acts.filter(a => ['ok', 'skip'].includes(resultaatPerActiviteit[a.id])).length,
    begonnen: acts.filter(a => resultaatPerActiviteit[a.id] && resultaatPerActiviteit[a.id] !== 'open').length,
  };
}

// Indicatieve doorrekening van de einddatum. Scenario's die al achterlopen kunnen
// niet eerder dan het eerstvolgende dagdeel (maandag t/m donderdag; de vrijdag is
// reserve) en schuiven hun vervolgscenario's in de flow mee. Houdt GEEN rekening
// met de beschikbaarheid van partijen; het is een inschatting, geen nieuwe planning.
function planningVerwachtEinde(items, nuIdx) {
  const byId = {}; items.forEach(i => { byId[i.id] = i; });
  const volgendeSlot = idx => { idx = Math.max(idx, 0); return (idx % 10 >= 8) ? idx + (10 - idx % 10) : idx; };  // vrijdag overslaan
  const verschuif = (start, n) => { let s = volgendeSlot(start); for (let k = 1; k < n; k++) s = volgendeSlot(s + 1); return s; };
  const proj = {};
  const volgorde = [...items].sort((a, b) => a.s0 - b.s0);
  volgorde.forEach(i => {
    if (i.status === 'afgerond') { proj[i.id] = { s0: i.s0, s1: i.s1, afgerond: true }; return; }
    let start = i.s0;
    if (i.status === 'achter' || i.status === 'nu') start = Math.max(start, Math.ceil(Math.max(0, i.status === 'achter' ? nuIdx + 0.5 : nuIdx)));
    const vg = i.volgtOp && proj[i.volgtOp];
    if (vg && !vg.afgerond) start = Math.max(start, vg.s1 + 1);
    const verschoven = start > i.s0 || (i.status === 'achter');
    proj[i.id] = verschoven ? { s0: volgendeSlot(start), s1: verschuif(start, i.duur) } : { s0: i.s0, s1: i.s1 };
  });
  const gepland = Math.max(...items.map(i => i.s1));
  const verwacht = Math.max(...Object.values(proj).map(p => p.s1));
  const geschoven = items.filter(i => proj[i.id] && !proj[i.id].afgerond && proj[i.id].s1 > i.s1).map(i => i.id);
  return { geplandEinde: gepland, verwachtEinde: verwacht, geschoven, proj };
}
