'use strict';
/*
 * OCEANOVA — serveur de l'application et passerelle vers les bases scientifiques.
 * Node.js 18+, aucune dépendance.
 *
 * Sources (sans clé) :
 *  - WoRMS, World Register of Marine Species : https://www.marinespecies.org/rest/
 *  - OBIS, Ocean Biodiversity Information System, API v3 : https://api.obis.org/
 *
 * Règles (reprises de TAXONOMIA AI) :
 *  - aucun nom ni chiffre inventé : tout vient d'une réponse réellement reçue, sinon le champ est vide ;
 *  - chaque réponse indique sa source et la date de lecture ;
 *  - une occurrence OBIS atteste une présence publiée, pas une abondance ; son absence ne prouve rien.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const WORMS = (process.env.WORMS_API || 'https://www.marinespecies.org/rest').replace(/\/$/, '');
const OBIS = (process.env.OBIS_API || 'https://api.obis.org/v3').replace(/\/$/, '');
const TAXO = (process.env.TAXONOMIA_API || 'https://taxonomia-api-f4zd.onrender.com').replace(/\/$/, '');
const INAT = (process.env.INAT_API || 'https://api.inaturalist.org/v1').replace(/\/$/, '');
const PUBLIC = path.join(__dirname, 'public');
const TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS) || 15000;
const CACHE_TTL_MS = 24 * 3600 * 1000;
const CACHE_MAX = 5000;
const PAGE_SIZE = 30;
const MAX_PAGES = 999; // ~30 000 espèces par groupe et par zone

/* Groupes de l'atlas : noms de taxons résolus en AphiaID auprès de WoRMS au premier usage */
const GROUPES = {
  poissons:     {titre: 'Poissons',           taxons: ['Actinopterygii', 'Elasmobranchii', 'Holocephali', 'Myxini', 'Petromyzonti']},
  mammiferes:   {titre: 'Mammifères marins',  taxons: ['Mammalia']},
  mollusques:   {titre: 'Mollusques',         taxons: ['Mollusca']},
  crustaces:    {titre: 'Crustacés',          taxons: ['Crustacea']},
  tortues:      {titre: 'Tortues marines',    taxons: ['Cheloniidae', 'Dermochelyidae']},
  cnidaires:    {titre: 'Coraux et méduses',  taxons: ['Cnidaria']},
  echinodermes: {titre: 'Étoiles et oursins', taxons: ['Echinodermata']},
  eponges:      {titre: 'Éponges',            taxons: ['Porifera']},
  algues:       {titre: 'Algues',             taxons: ['Rhodophyta', 'Phaeophyceae', 'Chlorophyta']},
  vers:         {titre: 'Vers marins',        taxons: ['Annelida']},
  oiseaux:      {titre: 'Oiseaux côtiers et marins', taxons: ['Aves']}
};

/* Zones : rectangles approximatifs (WKT, longitude latitude), annoncés comme tels dans l'application */
const ZONES = {
  monde: {titre: 'Monde entier', wkt: null},
  'golfe-de-guinee': {titre: 'Golfe de Guinée (zone approximative)', wkt: 'POLYGON((-10 -3,12 -3,12 8,-10 8,-10 -3))'},
  'cote-d-ivoire': {titre: "Côte d'Ivoire, eaux côtières (zone approximative)", wkt: 'POLYGON((-8.6 1.5,-2.5 1.5,-2.5 5.5,-8.6 5.5,-8.6 1.5))'}
};

const IUCN = ['EX', 'EW', 'CR', 'EN', 'VU', 'NT', 'LC', 'DD'];

/* ---------- Cache mémoire ---------- */
const cache = new Map();
function cacheGet(k, ttl = CACHE_TTL_MS) {
  const e = cache.get(k);
  if (!e) return undefined;
  if (Date.now() - e.t > ttl) { cache.delete(k); return undefined; }
  return e.v;
}
function cacheSet(k, v) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(k, {t: Date.now(), v});
}

/* ---------- Appels aux sources ---------- */
class SourceError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}
const health = {worms: null, obis: null, taxonomia: null, inat: null};

const NAMES = {worms: 'WoRMS', obis: 'OBIS', taxonomia: 'TAXONOMIA', inat: 'iNaturalist'};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(source, url, opts = {}) {
  const {ttl = CACHE_TTL_MS, wake = false} = opts;
  const hit = cacheGet(url, ttl);
  if (hit !== undefined) return hit;
  if (!wake) return fetchJSON(source, url, opts);
  /* Service gratuit Render en veille : pendant le réveil (environ une minute), il répond 429 ou 503. On réessaie. */
  const until = Date.now() + (Number(process.env.WAKE_MAX_MS) || 90000);
  for (let n = 0; ; n++) {
    try { return await fetchJSON(source, url, opts); }
    catch (e) {
      if (!(e instanceof SourceError) || ![429, 502, 503, 504].includes(e.upstream) || Date.now() > until) throw e;
      await sleep(Math.min(8000, 1500 * (n + 1)));
    }
  }
}
async function fetchJSON(source, url, {ttl = CACHE_TTL_MS, timeout = TIMEOUT_MS, nocache = false} = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(url, {headers: {accept: 'application/json', 'user-agent': 'OCEANOVA/1.0 (plateforme educative)'}, signal: ctrl.signal});
  } catch (e) {
    health[source] = {ok: false, at: new Date().toISOString(), detail: e.name === 'AbortError' ? 'délai dépassé' : 'injoignable'};
    throw new SourceError(`${NAMES[source]} ne répond pas pour le moment.`);
  } finally { clearTimeout(timer); }
  health[source] = {ok: res.ok || res.status === 204 || res.status === 404, at: new Date().toISOString(), detail: `HTTP ${res.status}`};
  if (res.status === 204 || res.status === 404) { cacheSet(url, null); return null; } // WoRMS : 204 = aucun résultat
  if (!res.ok) { const err = new SourceError(res.status === 429 || res.status === 503 ? `${NAMES[source]} est en train de démarrer, réessayez dans une minute.` : `${NAMES[source]} a répondu ${res.status}.`); err.upstream = res.status; throw err; }
  const body = await res.json();
  if (!nocache) cacheSet(url, body);
  return body;
}
const enc = encodeURIComponent;
const qs = o => Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');

async function aphiaIdByName(name) {
  const id = await getJSON('worms', `${WORMS}/AphiaIDByName/${enc(name)}?${qs({marine_only: 'false'})}`);
  if (typeof id === 'number' && id > 0) return id;
  /* -999 : plusieurs fiches portent ce nom ; on retient la fiche acceptée qui porte exactement ce nom */
  const recs = await getJSON('worms', `${WORMS}/AphiaRecordsByName/${enc(name)}?${qs({like: 'false', marine_only: 'false', offset: 1})}`);
  const r = Array.isArray(recs) ? recs.find(x => x && x.scientificname === name && x.status === 'accepted') : null;
  if (r && r.AphiaID) return r.AphiaID;
  throw new SourceError(`Taxon « ${name} » introuvable dans WoRMS.`);
}
async function groupIds(key) {
  /* Un nom introuvable n'empêche pas les autres de ce groupe */
  const ids = (await Promise.all(GROUPES[key].taxons.map(n => aphiaIdByName(n).catch(() => null)))).filter(Boolean);
  if (!ids.length) throw new SourceError('Groupe indisponible dans WoRMS pour le moment.');
  return ids;
}

async function vernaculars(aphiaId) {
  const rows = await getJSON('worms', `${WORMS}/AphiaVernacularsByAphiaID/${aphiaId}`);
  return Array.isArray(rows) ? rows.filter(v => v && v.vernacular).map(v => ({nom: String(v.vernacular), langue: v.language_code || v.language || null})) : [];
}
function pickName(list, lang) {
  const codes = lang === 'fr' ? ['fra', 'fre', 'fr', 'French'] : ['eng', 'en', 'English'];
  const v = list.find(x => codes.includes(x.langue));
  return v ? v.nom.charAt(0).toUpperCase() + v.nom.slice(1) : null;
}

/* Exécute des tâches avec un nombre limité d'appels simultanés */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } }
  }));
  return out;
}

function checklistRow(r) {
  const cat = typeof r.category === 'string' && IUCN.includes(r.category.toUpperCase()) ? r.category.toUpperCase() : null;
  return {
    id: r.taxonID ?? r.taxonid ?? null,
    nom_scientifique: r.acceptedNameUsage || r.scientificName || null,
    rang: r.taxonRank || null,
    famille: r.family || null, ordre: r.order || null, classe: r.class || null,
    occurrences_obis: Number.isFinite(r.records) ? r.records : null,
    uicn: cat
  };
}

/* ---------- Quiz du jour : questions construites à partir des données réelles ---------- */
const QUIZ_GROUPES = ['poissons', 'mammiferes', 'mollusques', 'crustaces', 'tortues', 'cnidaires', 'echinodermes', 'oiseaux'];
const UICN_FR = {CR: 'En danger critique', EN: 'En danger', VU: 'Vulnérable', NT: 'Quasi menacé'};
function rng(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (const c of seedText) { h = Math.imul(h ^ c.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
const shuffle = (arr, r) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const capFr = s => s.charAt(0).toUpperCase() + s.slice(1);
function quizDate(d) {
  const today = new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(d || '')) {
    const t = Date.parse(d + 'T00:00:00Z');
    if (Number.isFinite(t) && Math.abs(t - today.getTime()) < 2 * 864e5) return d;
  }
  return today.toISOString().slice(0, 10);
}
async function quizPool() {
  const k = 'quiz-pool'; const hit = cacheGet(k, 24 * 3600e3); if (hit) return hit;
  const [p0, p1, ...gs] = await Promise.all([
    apiCatalogue({groupe: 'tous', zone: 'monde', page: 0}, {redlist: true}),
    apiCatalogue({groupe: 'tous', zone: 'monde', page: 1}, {redlist: true}).catch(() => ({especes: []})),
    ...QUIZ_GROUPES.map(g => apiCatalogue({groupe: g, zone: 'monde', page: 0}).catch(() => ({especes: [], groupe: g})))
  ]);
  const named = e => e.nom_fr && e.nom_fr.length > 2 && e.nom_fr.toLowerCase() !== e.nom_scientifique.toLowerCase();
  const menacees = [...p0.especes, ...p1.especes].filter(e => named(e) && UICN_FR[e.uicn]);
  const groupes = gs.map((r, i) => ({groupe: QUIZ_GROUPES[i], especes: r.especes.filter(named)})).filter(g => g.especes.length);
  const v = {menacees, groupes};
  if (menacees.length >= 8 && groupes.length >= 4) cacheSet(k, v);
  return v;
}
async function apiQuiz(q) {
  const date = quizDate(q.date);
  const k = 'quiz:' + date; const hit = cacheGet(k, 36 * 3600e3); if (hit) return hit;
  const {menacees, groupes} = await quizPool();
  if (menacees.length < 8 || groupes.length < 4) throw new SourceError('Pas assez de données pour composer le quiz du jour.');
  const r = rng('oceanova-' + date);
  const tous = [...menacees, ...groupes.flatMap(g => g.especes.map(e => ({...e, groupe: g.groupe})))];
  const uniq = new Map(); tous.forEach(e => { if (!uniq.has(e.id)) uniq.set(e.id, e); });
  const pool = [...uniq.values()];
  const used = new Set();
  const pick = list => { const c = shuffle(list, r).find(e => !used.has(e.id)); if (c) used.add(c.id); return c; };
  const distract = (bonne, list, key, n = 3) => {
    const seen = new Set([String(bonne[key]).toLowerCase()]); const out = [];
    for (const e of shuffle(list, r)) { const v = String(e[key]).toLowerCase(); if (!seen.has(v)) { seen.add(v); out.push(e[key]); } if (out.length === n) break; }
    return out;
  };
  const sp = e => ({id: e.id, nom_scientifique: e.nom_scientifique, nom_fr: capFr(e.nom_fr)});
  const mk = (type, question, bonne, autres, e, explication) => {
    const choix = shuffle([bonne, ...autres], r);
    return {type, question, choix, reponse: choix.indexOf(bonne), espece: sp(e), explication};
  };
  const questions = [];
  // 1. nom commun -> nom scientifique
  let e = pick(pool);
  questions.push(mk('nom_scientifique', `Quel est le nom scientifique de l'espèce appelée « ${capFr(e.nom_fr)} » ?`, e.nom_scientifique, distract(e, pool, 'nom_scientifique'), e,
    `« ${capFr(e.nom_fr)} » est l'un des noms communs de ${e.nom_scientifique} (source : WoRMS).`));
  // 2. statut Liste rouge
  e = pick(menacees);
  questions.push(mk('uicn', `Quel est le statut de « ${capFr(e.nom_fr)} » (${e.nom_scientifique}) sur la Liste rouge de l'UICN ?`, UICN_FR[e.uicn], Object.values(UICN_FR).filter(v => v !== UICN_FR[e.uicn]), e,
    `${e.nom_scientifique} est classé « ${UICN_FR[e.uicn]} » (${e.uicn}) sur la Liste rouge de l'UICN, d'après OBIS.`));
  // 3. groupe
  const g = shuffle(groupes, r)[0]; e = pick(g.especes) || g.especes[0];
  questions.push(mk('groupe', `À quel groupe appartient « ${capFr(e.nom_fr)} » (${e.nom_scientifique}) ?`, GROUPES[g.groupe].titre,
    shuffle(groupes.filter(x => x.groupe !== g.groupe), r).slice(0, 3).map(x => GROUPES[x.groupe].titre), e,
    `${e.nom_scientifique} fait partie des ${GROUPES[g.groupe].titre.toLowerCase()} (classification WoRMS).`));
  // 4. nom scientifique -> nom commun
  e = pick(pool);
  questions.push(mk('nom_fr', `Quel nom commun désigne ${e.nom_scientifique} ?`, capFr(e.nom_fr), distract(e, pool, 'nom_fr').map(capFr), e,
    `${e.nom_scientifique} est appelé « ${capFr(e.nom_fr)} » en français (source : WoRMS).`));
  // 5. laquelle est la plus menacée
  const quatre = shuffle(menacees.filter(x => !used.has(x.id)), r);
  const rangU = {CR: 0, EN: 1, VU: 2, NT: 3};
  const choixM = []; const cats = new Set();
  for (const x of quatre) { if (!cats.has(x.uicn)) { cats.add(x.uicn); choixM.push(x); } if (choixM.length === 4) break; }
  if (choixM.length >= 2) {
    const top = choixM.slice().sort((a, b) => rangU[a.uicn] - rangU[b.uicn])[0];
    questions.push(mk('plus_menacee', 'Parmi ces espèces, laquelle est la plus menacée selon la Liste rouge de l\'UICN ?', capFr(top.nom_fr),
      choixM.filter(x => x !== top).map(x => capFr(x.nom_fr)), top,
      choixM.map(x => `${capFr(x.nom_fr)} : ${UICN_FR[x.uicn]}`).join(' · ') + '.'));
  }
  const v = {date, questions, source: 'Questions générées à partir d\'OBIS, de WoRMS et de la Liste rouge de l\'UICN (via OBIS).'};
  cacheSet(k, v);
  return v;
}

/* ---------- Points d'accès ---------- */
async function allGroupIds() {
  const lists = await Promise.all(Object.keys(GROUPES).map(k => groupIds(k).catch(() => [])));
  return [...new Set(lists.flat())];
}

/* ---------- Ordre alphabétique : liste complète d'un groupe (et d'une zone), triée et gardée 24 h ---------- */
const AZ_CHUNK = 2000;
const azPending = new Map();
async function fullList(groupe, zone, redlist) {
  const k = `az:${redlist ? 'rl' : 'ck'}:${groupe}:${zone}`;
  const hit = cacheGet(k, 24 * 3600e3); if (hit) return hit;
  if (azPending.has(k)) return azPending.get(k);
  const job = (async () => {
    const ids = groupe === 'tous' ? await allGroupIds() : await groupIds(groupe);
    const url = skip => `${OBIS}/checklist${redlist ? '/redlist' : ''}?${qs({taxonid: ids.join(','), geometry: ZONES[zone].wkt, size: AZ_CHUNK, skip})}`;
    const opts = {nocache: true, timeout: 60000};
    const first = await fetchJSON('obis', url(0), opts);
    if (!first || !Array.isArray(first.results)) throw new SourceError('Réponse OBIS inattendue.');
    const total = Number.isFinite(first.total) ? first.total : first.results.length;
    const skips = []; for (let s = AZ_CHUNK; s < total; s += AZ_CHUNK) skips.push(s);
    const rest = await pool(skips, 4, s => fetchJSON('obis', url(s), opts));
    if (rest.some(r => !r || !Array.isArray(r.results))) throw new SourceError("OBIS n'a pas renvoyé la liste complète, réessayez dans un instant.");
    const seen = new Set();
    const rows = [first, ...rest].flatMap(r => r.results).map(checklistRow)
      .filter(r => r.id && r.nom_scientifique && (!r.rang || r.rang === 'Species') && !seen.has(r.id) && seen.add(r.id))
      .sort((a, b) => a.nom_scientifique.localeCompare(b.nom_scientifique, 'fr', {sensitivity: 'base'}));
    const v = {rows, total};
    cacheSet(k, v);
    return v;
  })();
  azPending.set(k, job);
  try { return await job; } finally { azPending.delete(k); }
}
async function apiCatalogue(q, {redlist = false} = {}) {
  const groupe = GROUPES[q.groupe] ? q.groupe : (redlist && q.groupe === 'tous' ? 'tous' : 'poissons');
  const zone = ZONES[q.zone] ? q.zone : 'monde';
  const page = Math.max(0, Math.min(MAX_PAGES, parseInt(q.page, 10) || 0));
  const az = q.tri === 'az';
  let body, rows;
  if (az) {
    const all = await fullList(groupe, zone, redlist);
    body = {total: all.total, especes: all.rows.length};
    rows = all.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(r => ({...r}));
  } else {
    const ids = groupe === 'tous' ? await allGroupIds() : await groupIds(groupe);
    body = await getJSON('obis', `${OBIS}/checklist${redlist ? '/redlist' : ''}?${qs({taxonid: ids.join(','), geometry: ZONES[zone].wkt, size: PAGE_SIZE, skip: page * PAGE_SIZE})}`);
    if (!body || !Array.isArray(body.results)) throw new SourceError('Réponse OBIS inattendue.');
    rows = body.results.map(checklistRow).filter(r => r.id && r.nom_scientifique && (!r.rang || r.rang === 'Species'));
  }
  const names = await pool(rows, 6, r => vernaculars(r.id));
  rows.forEach((r, i) => { const v = names[i] || []; r.nom_fr = pickName(v, 'fr'); r.nom_en = pickName(v, 'en'); });
  return {
    groupe, zone, zone_titre: ZONES[zone].titre, page, taille_page: PAGE_SIZE, liste_rouge: redlist, tri: az ? 'az' : 'observations',
    total_taxons_obis: Number.isFinite(body.total) ? body.total : null,
    total_especes: az ? body.especes : null,
    suivante: (page + 1) * PAGE_SIZE < (az ? body.especes : (body.total || 0)) && page < MAX_PAGES,
    especes: rows,
    source: {nom: 'OBIS (liste des taxons observés) et WoRMS (noms communs)', lu_le: new Date().toISOString()},
    avertissement: "Une espèce figure ici parce qu'au moins une observation a été publiée dans OBIS. Le nombre d'occurrences n'est pas une abondance."
  };
}

async function apiEspece(id) {
  const aphia = parseInt(id, 10);
  if (!(aphia > 0)) throw new SourceError('Identifiant invalide.', 400);
  const [rec, cls, vern, chk] = await Promise.all([
    getJSON('worms', `${WORMS}/AphiaRecordByAphiaID/${aphia}`),
    getJSON('worms', `${WORMS}/AphiaClassificationByAphiaID/${aphia}`).catch(() => null),
    vernaculars(aphia).catch(() => []),
    getJSON('obis', `${OBIS}/checklist?${qs({taxonid: aphia, size: 1})}`).catch(() => null)
  ]);
  if (!rec || !rec.AphiaID) throw new SourceError('Espèce introuvable dans WoRMS.', 404);
  const classification = [];
  for (let n = cls; n && n.AphiaID; n = n.child) classification.push({rang: n.rank, nom: n.scientificname});
  const obisRow = chk && Array.isArray(chk.results) ? chk.results.find(r => (r.taxonID ?? r.taxonid) === aphia) : null;
  const o = obisRow ? checklistRow(obisRow) : null;
  const milieux = [['isMarine', 'marin'], ['isBrackish', 'saumâtre'], ['isFreshwater', 'eau douce'], ['isTerrestrial', 'terrestre']]
    .filter(([k]) => rec[k] === 1 || rec[k] === true).map(([, l]) => l);
  return {
    id: rec.AphiaID, nom_scientifique: rec.scientificname, autorite: rec.authority || null, rang: rec.rank || null,
    statut_worms: rec.status || null, nom_valide: rec.valid_name || null, id_valide: rec.valid_AphiaID || null,
    eteinte: rec.isExtinct === 1, milieux,
    nom_fr: pickName(vern, 'fr'), nom_en: pickName(vern, 'en'),
    noms_communs: vern.filter(v => ['fra', 'fre', 'eng', 'spa', 'por'].includes(v.langue)).slice(0, 12),
    classification,
    famille: rec.family || null, ordre: rec.order || null, classe: rec.class || null, embranchement: rec.phylum || null,
    occurrences_obis: o ? o.occurrences_obis : null, uicn: o ? o.uicn : null,
    liens: {worms: rec.url || `https://www.marinespecies.org/aphia.php?p=taxdetails&id=${aphia}`, obis: `https://obis.org/taxon/${aphia}`},
    citation_worms: rec.citation || null,
    source: {nom: 'WoRMS et OBIS', lu_le: new Date().toISOString()}
  };
}

async function apiRecherche(q) {
  const t = String(q.q || '').trim().slice(0, 80);
  if (t.length < 3) throw new SourceError('Saisissez au moins 3 lettres.', 400);
  const [byName, byVern] = await Promise.all([
    getJSON('worms', `${WORMS}/AphiaRecordsByName/${enc(t)}?${qs({like: 'true', marine_only: 'true', offset: 1})}`).catch(() => null),
    getJSON('worms', `${WORMS}/AphiaRecordsByVernacular/${enc(t)}?${qs({like: 'true', offset: 1})}`).catch(() => null)
  ]);
  const seen = new Set(), out = [];
  for (const r of [...(byVern || []), ...(byName || [])]) {
    if (!r || !r.AphiaID || r.rank !== 'Species' || r.status !== 'accepted' || seen.has(r.AphiaID)) continue;
    seen.add(r.AphiaID);
    out.push({id: r.AphiaID, nom_scientifique: r.scientificname, famille: r.family || null, classe: r.class || null});
    if (out.length >= 40) break;
  }
  const names = await pool(out, 6, r => vernaculars(r.id));
  out.forEach((r, i) => { r.nom_fr = pickName(names[i] || [], 'fr'); });
  return {requete: t, especes: out, source: {nom: 'WoRMS', lu_le: new Date().toISOString()}};
}

/* Totaux par groupe : nombre d'espèces (statistiques OBIS) et de taxons (liste OBIS), sans noms communs */
async function apiTotaux(q) {
  const zone = ZONES[q.zone] ? q.zone : 'monde';
  const rows = await pool(Object.keys(GROUPES), 4, async k => {
    const ids = await groupIds(k);
    const f = {taxonid: ids.join(','), geometry: ZONES[zone].wkt};
    const [st, ch] = await Promise.all([
      getJSON('obis', `${OBIS}/statistics?${qs(f)}`).catch(() => null),
      getJSON('obis', `${OBIS}/checklist?${qs({...f, size: 1})}`).catch(() => null)
    ]);
    return {groupe: k, titre: GROUPES[k].titre,
      especes: st && Number.isFinite(st.species) ? st.species : null,
      taxons: ch && Number.isFinite(ch.total) ? ch.total : null,
      occurrences: st && Number.isFinite(st.records) ? st.records : null};
  });
  const groupes = rows.filter(Boolean);
  const sum = key => groupes.every(g => g[key] != null) ? groupes.reduce((a, g) => a + g[key], 0) : null;
  const rl = await getJSON('obis', `${OBIS}/checklist/redlist?${qs({taxonid: (await allGroupIds()).join(','), geometry: ZONES[zone].wkt, size: 1})}`).catch(() => null);
  return {zone, zone_titre: ZONES[zone].titre, groupes, total_especes: sum('especes'), total_taxons: sum('taxons'),
    total_liste_rouge: rl && Number.isFinite(rl.total) ? rl.total : null,
    source: {nom: 'OBIS (statistiques et liste des taxons)', lu_le: new Date().toISOString()}};
}

/* ---------- Photos : iNaturalist, licences libres uniquement ----------
 * Seules les photos sous licence Creative Commons (ou CC0) sont gardées, avec l'auteur et la licence.
 * iNaturalist demande de rester sous 60 requêtes par minute : les appels sont espacés et mis en cache 7 jours.
 */
const FREE = {'cc0': 'CC0', 'cc-by': 'CC BY', 'cc-by-sa': 'CC BY-SA', 'cc-by-nc': 'CC BY-NC', 'cc-by-nc-sa': 'CC BY-NC-SA', 'cc-by-nd': 'CC BY-ND', 'cc-by-nc-nd': 'CC BY-NC-ND'};
const PHOTO_TTL = 7 * 24 * 3600 * 1000;
const IMG_HOSTS = /^https:\/\/(static\.inaturalist\.org|inaturalist-open-data\.s3\.amazonaws\.com)\//;
let inatNext = 0;
async function inatGet(url) {
  const hit = cacheGet(url, PHOTO_TTL);
  if (hit !== undefined) return hit;
  const wait = Math.max(0, inatNext - Date.now());
  inatNext = Math.max(Date.now(), inatNext) + 1100;          // ~55 requêtes par minute au plus
  if (wait > 20000) throw new SourceError('Trop de photos demandées en même temps, réessayez dans un instant.', 503);
  if (wait) await sleep(wait);
  return getJSON('inat', url, {ttl: PHOTO_TTL});
}
function photoOf(p, inatId) {
  if (!p || !FREE[p.license_code]) return null;
  const sq = p.square_url || p.url, med = p.medium_url || (sq && sq.replace('/square.', '/medium.'));
  if (!med || !IMG_HOSTS.test(med)) return null;
  return {miniature: (sq && IMG_HOSTS.test(sq)) ? sq : med, moyenne: med, grande: p.large_url && IMG_HOSTS.test(p.large_url) ? p.large_url : med.replace('/medium.', '/large.'),
    credit: String(p.attribution || '').slice(0, 200), licence: FREE[p.license_code],
    page: `https://www.inaturalist.org/photos/${Number(p.id) || ''}`, source: 'iNaturalist', taxon: `https://www.inaturalist.org/taxa/${inatId}`};
}
async function apiPhotos(q) {
  const nom = String(q.nom || '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Z][a-z-]+ [a-z-]+( [a-z-]+)?$/.test(nom)) throw new SourceError('Nom scientifique attendu (Genre espèce).', 400);
  const galerie = q.galerie === '1';
  const body = await inatGet(`${INAT}/taxa?${qs({q: nom, rank: 'species,subspecies', per_page: 10, is_active: 'true'})}`);
  const t = body && Array.isArray(body.results) ? body.results.find(r => r && String(r.name).toLowerCase() === nom.toLowerCase()) : null;
  if (!t) return {nom, photos: [], source: 'iNaturalist'};
  let photos = [photoOf(t.default_photo, t.id)].filter(Boolean);
  if (galerie) {
    const full = await inatGet(`${INAT}/taxa/${Number(t.id)}`).catch(() => null);
    const r = full && Array.isArray(full.results) ? full.results[0] : null;
    if (r && Array.isArray(r.taxon_photos)) {
      const more = r.taxon_photos.map(tp => photoOf(tp && tp.photo, t.id)).filter(Boolean);
      const seen = new Set(photos.map(p => p.moyenne));
      photos = photos.concat(more.filter(p => !seen.has(p.moyenne) && seen.add(p.moyenne))).slice(0, 8);
    }
  }
  return {nom, inat_id: t.id, photos, source: 'iNaturalist (photos sous licence libre)'};
}

/* ---------- Laboratoire TAXONOMIA AI (catalogue vérifié, lecture publique) ----------
 * Le serveur appelle TAXONOMIA à la place du navigateur : aucune modification de sa sécurité (CORS) n'est nécessaire.
 * Le service gratuit de Render s'endort : le premier appel peut prendre près d'une minute.
 */
const LABO = {ttl: 10 * 60 * 1000, timeout: Number(process.env.TAXONOMIA_TIMEOUT_MS) || 60000, wake: true};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const frName = list => { const v = (list || []).find(x => x && /^(fr|fra|fre|french|français)$/i.test(String(x.language || ''))); return v ? v.name : null; };

async function apiLaboEspeces(q) {
  const page = Math.max(1, Math.min(500, parseInt(q.page, 10) || 1));
  const body = await getJSON('taxonomia', `${TAXO}/taxa?${qs({q: String(q.q || '').trim().slice(0, 100), page, page_size: PAGE_SIZE})}`, LABO);
  if (!body || !Array.isArray(body.items)) throw new SourceError('Réponse TAXONOMIA inattendue.');
  return {
    page, total: Number.isFinite(body.total) ? body.total : null, suivante: page * PAGE_SIZE < (body.total || 0),
    especes: body.items.map(t => ({id: t.id, aphia_id: t.aphia_id, nom_scientifique: t.scientific_name, autorite: t.authority,
      rang: t.rank, statut_worms: t.status, famille: t.family, classe: t.class_name, occurrences: t.occurrences,
      nom_commun: t.vernacular, sensible: !!t.sensitive})),
    source: {nom: 'TAXONOMIA AI (catalogue du laboratoire)', lu_le: new Date().toISOString()}
  };
}

async function apiLaboEspece(id) {
  if (!UUID.test(id)) throw new SourceError('Identifiant invalide.', 400);
  const [t, occ] = await Promise.all([
    getJSON('taxonomia', `${TAXO}/taxa/${id}`, LABO),
    getJSON('taxonomia', `${TAXO}/taxa/${id}/occurrences`, LABO).catch(() => null)
  ]);
  if (!t || !t.id) throw new SourceError('Espèce introuvable dans le catalogue TAXONOMIA.', 404);
  const st = t.occurrence_stats || {}, h = t.habitat || {};
  const points = occ && Array.isArray(occ.features) ? occ.features.slice(0, 3000)
    .map(f => f && f.geometry && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates.slice(0, 2).map(Number) : null)
    .filter(c => c && c.every(Number.isFinite)) : [];
  return {
    id: t.id, aphia_id: t.aphia_id, nom_scientifique: t.scientific_name, autorite: t.authority, rang: t.rank,
    statut_worms: t.status, nom_valide: t.valid_name, nom_fr: frName(t.vernaculars), noms_communs: (t.vernaculars || []).slice(0, 12).map(v => ({nom: v.name, langue: v.language})),
    classification: (t.classification || []).map(c => ({rang: c.rank, nom: c.name})),
    synonymes: Array.isArray(t.synonyms) ? t.synonyms.length : null,
    famille: t.family, classe: t.class_name,
    milieux: [['marine', 'marin'], ['brackish', 'saumâtre'], ['freshwater', 'eau douce'], ['terrestrial', 'terrestre']].filter(([k]) => h[k]).map(([, l]) => l),
    eteinte: !!t.is_extinct, sensible: !!t.sensitive,
    occurrences: t.occurrences, obis_total: t.obis_total_records,
    profondeur: {min: st.depth_min_m ?? null, max: st.depth_max_m ?? null}, annees: {min: st.year_min ?? null, max: st.year_max ?? null},
    jeux_de_donnees: (st.datasets || []).slice(0, 8).map(d => ({titre: d.title, occurrences: d.records})),
    carte: {points, floutee: !!(occ && occ.meta && occ.meta.blurred), total: occ && occ.meta ? occ.meta.total_stored : null},
    limites: t.limits || [],
    liens: {worms: t.provenance && t.provenance.worms ? t.provenance.worms.url : null, obis: t.provenance && t.provenance.obis ? t.provenance.obis.url : null,
      taxonomia: process.env.TAXONOMIA_WEB ? `${process.env.TAXONOMIA_WEB.replace(/\/$/, '')}/catalogue/fiche?id=${t.id}` : null},
    lu_worms_le: t.provenance && t.provenance.worms ? t.provenance.worms.fetched_at : null,
    source: {nom: 'TAXONOMIA AI', lu_le: new Date().toISOString()}
  };
}

/* ---------- Serveur HTTP ---------- */
const hits = new Map();
function limited(ip) {
  const now = Date.now(), w = hits.get(ip) || [];
  const recent = w.filter(t => now - t < 60000);
  recent.push(now); hits.set(ip, recent);
  if (hits.size > 10000) hits.clear();
  return recent.length > 300;
}
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, {
    'content-type': type, 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin',
    'access-control-allow-origin': '*', ...extra
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
/* Vidéo : lecture par morceaux (requêtes Range), exigée par Safari et iOS */
function sendVideo(req, res, file) {
  const size = fs.statSync(file).size;
  const base = {'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff'};
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m || (m[1] === '' && m[2] === '')) { res.writeHead(200, {...base, 'content-length': size}); return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res); }
  let start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  let end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) { res.writeHead(416, {...base, 'content-range': `bytes */${size}`}); return res.end(); }
  res.writeHead(206, {...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1});
  return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, {start, end}).pipe(res);
}
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json'};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const p = url.pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, {erreur: 'Méthode non autorisée.'});
  try {
    if (p.startsWith('/api/')) {
      const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      if (limited(ip)) return send(res, 429, {erreur: 'Trop de demandes, réessayez dans une minute.'});
      const q = Object.fromEntries(url.searchParams);
      if (p === '/api/photos') return send(res, 200, await apiPhotos(q), undefined, {'cache-control': 'public, max-age=86400'});
      if (p === '/api/totaux') return send(res, 200, await apiTotaux(q), undefined, {'cache-control': 'public, max-age=3600'});
      if (p === '/api/labo/especes') return send(res, 200, await apiLaboEspeces(q), undefined, {'cache-control': 'public, max-age=300'});
      const ml = p.match(/^\/api\/labo\/espece\/([0-9a-fA-F-]{36})$/);
      if (ml) return send(res, 200, await apiLaboEspece(ml[1]), undefined, {'cache-control': 'public, max-age=300'});
      if (p === '/api/sante') return send(res, 200, {ok: true, labo: true, sources: health, groupes: Object.fromEntries(Object.entries(GROUPES).map(([k, g]) => [k, g.titre])), zones: Object.fromEntries(Object.entries(ZONES).map(([k, z]) => [k, z.titre]))});
      if (p === '/api/quiz') return send(res, 200, await apiQuiz(q), undefined, {'cache-control': 'public, max-age=600'});
      if (p === '/api/protegees') return send(res, 200, await apiCatalogue(q, {redlist: true}), undefined, {'cache-control': 'public, max-age=3600'});
      if (p === '/api/catalogue') return send(res, 200, await apiCatalogue(q), undefined, {'cache-control': 'public, max-age=3600'});
      if (p === '/api/recherche') return send(res, 200, await apiRecherche(q), undefined, {'cache-control': 'public, max-age=3600'});
      const m = p.match(/^\/api\/espece\/(\d+)$/);
      if (m) return send(res, 200, await apiEspece(m[1]), undefined, {'cache-control': 'public, max-age=3600'});
      return send(res, 404, {erreur: 'Adresse inconnue.'});
    }
    /* Fichiers de l'application */
    let file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC)) return send(res, 403, 'Interdit', 'text/plain; charset=utf-8');
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    if (type === 'video/mp4') return sendVideo(req, res, file);
    return send(res, 200, fs.readFileSync(file), type, {'cache-control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=86400'});
  } catch (e) {
    const status = e instanceof SourceError ? e.status : 500;
    if (!(e instanceof SourceError)) console.error(e);
    return send(res, status, {erreur: e instanceof SourceError ? e.message : 'Erreur interne.'});
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`OCEANOVA en ligne sur le port ${PORT}`));
module.exports = {server, GROUPES, ZONES};
