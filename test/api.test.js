'use strict';
/* Tests contre de faux serveurs WoRMS et OBIS (même principe que TAXONOMIA AI). Lancer : npm test */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

const calls = [];
let wakeHits = 0;
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://f');
  calls.push(u.pathname + u.search);
  const json = (b, s = 200) => { res.writeHead(s, {'content-type': 'application/json'}); res.end(JSON.stringify(b)); };
  const ids = {Actinopterygii: 10194, Elasmobranchii: 10193, Mammalia: 1837, Mollusca: 51, Crustacea: 1066, Aves: -999};
  let m;
  if ((m = u.pathname.match(/^\/worms\/AphiaIDByName\/(.+)$/))) return json(ids[decodeURIComponent(m[1])] ?? -999);
  if ((m = u.pathname.match(/^\/worms\/AphiaVernacularsByAphiaID\/(\d+)$/))) {
    if (m[1] === '127405') return json([{vernacular: 'poisson-lune', language_code: 'fra'}, {vernacular: 'ocean sunfish', language_code: 'eng'}]);
    if (+m[1] >= 900000) return json([{vernacular: 'espèce ' + m[1], language_code: 'fra'}]);
    res.writeHead(204); return res.end();
  }
  if (u.pathname === '/inat/taxa' && u.searchParams.get('q') === 'Mola mola') return json({results: [
    {id: 47227, name: 'Mola mola', default_photo: {id: 1, license_code: 'cc-by-nc', attribution: '(c) Ana, some rights reserved (CC BY-NC)', square_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/square.jpg', medium_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/medium.jpg'}}]});
  if (u.pathname === '/inat/taxa' && u.searchParams.get('q') === 'Gadus morhua') return json({results: [
    {id: 2, name: 'Gadus morhua', default_photo: {id: 9, license_code: null, attribution: '(c) X, all rights reserved', medium_url: 'https://static.inaturalist.org/photos/9/medium.jpg'}}]});
  if (u.pathname === '/inat/taxa/47227') return json({results: [{id: 47227, taxon_photos: [
    {photo: {id: 1, license_code: 'cc-by-nc', medium_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/1/medium.jpg'}},
    {photo: {id: 2, license_code: 'cc0', attribution: 'no rights reserved', medium_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/2/medium.jpg', large_url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/2/large.jpg'}},
    {photo: {id: 3, license_code: 'cc-by', medium_url: 'https://evil.example.com/x.jpg'}}]}]});
  const quizRow = (id, cat) => ({taxonID: id, acceptedNameUsage: 'Genus' + id + ' species', taxonRank: 'Species', records: 10, category: cat});
  if (u.pathname === '/obis/checklist/redlist' && !u.searchParams.get('geometry')) return json({total: 12, results:
    Array.from({length: 12}, (_, i) => quizRow(900000 + i + 30 * (+u.searchParams.get('skip') || 0), ['CR', 'EN', 'VU', 'NT'][i % 4]))});
  if (u.pathname === '/obis/checklist' && !u.searchParams.get('geometry') && ['1837', '51', '1066'].includes(u.searchParams.get('taxonid')))
    return json({total: 3, results: [0, 1, 2].map(i => quizRow(910000 + 100 * (+u.searchParams.get('taxonid') % 97) + i, 'LC'))});
  if (u.pathname === '/obis/checklist/redlist') return json({total: 3, results: [
    {taxonID: 137207, acceptedNameUsage: 'Eretmochelys imbricata', taxonRank: 'Species', records: 19696, category: 'CR'},
    {taxonID: 127405, acceptedNameUsage: 'Mola mola', taxonRank: 'Species', records: 4321, category: 'VU'}]});
  if (u.pathname === '/obis/statistics') return json({species: 1000, records: 50000, taxa: 1400});
  if (u.pathname === '/obis/checklist') {
    const tid = u.searchParams.get('taxonid');
    if (tid === '127405') return json({total: 1, results: [{taxonID: 127405, acceptedNameUsage: 'Mola mola', taxonRank: 'Species', records: 4321, category: 'VU'}]});
    return json({total: 2, results: [
      {taxonID: 127405, acceptedNameUsage: 'Mola mola', taxonRank: 'Species', records: 4321, category: 'VU', family: 'Molidae', class: 'Teleostei'},
      {taxonID: 125475, acceptedNameUsage: 'Molidae', taxonRank: 'Family', records: 9000}
    ]});
  }
  if (u.pathname === '/worms/AphiaRecordByAphiaID/127405') return json({AphiaID: 127405, scientificname: 'Mola mola', authority: '(Linnaeus, 1758)', rank: 'Species', status: 'accepted', isMarine: 1, isBrackish: 0, isFreshwater: 0, isExtinct: 0, family: 'Molidae', order: 'Tetraodontiformes', class: 'Teleostei', phylum: 'Chordata', url: 'https://www.marinespecies.org/aphia.php?p=taxdetails&id=127405'});
  if (u.pathname === '/worms/AphiaRecordByAphiaID/1') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/worms/AphiaClassificationByAphiaID/127405') return json({AphiaID: 2, rank: 'Kingdom', scientificname: 'Animalia', child: {AphiaID: 1821, rank: 'Phylum', scientificname: 'Chordata', child: null}});
  if (u.pathname === '/worms/AphiaRecordsByName/Aves') return json([{AphiaID: 1, scientificname: 'Aves', status: 'unaccepted'}, {AphiaID: 1836, scientificname: 'Aves', status: 'accepted'}]);
  if (u.pathname.startsWith('/worms/AphiaRecordsByName/')) return json([{AphiaID: 127405, scientificname: 'Mola mola', rank: 'Species', status: 'accepted', family: 'Molidae'}, {AphiaID: 5, scientificname: 'Mola', rank: 'Genus', status: 'accepted'}]);
  if (u.pathname.startsWith('/worms/AphiaRecordsByVernacular/')) return json([{AphiaID: 127405, scientificname: 'Mola mola', rank: 'Species', status: 'accepted'}]);
  const U = '11111111-2222-3333-4444-555555555555';
  if (u.pathname === '/taxo/taxa' && u.searchParams.get('q') === 'eveil' && (wakeHits++ < 2)) { res.writeHead(429); return res.end(); }
  if (u.pathname === '/taxo/taxa') return json({total: 1, page: 1, page_size: 30, items: [{id: U, aphia_id: 127405, scientific_name: 'Mola mola', authority: '(Linnaeus, 1758)', rank: 'Species', status: 'accepted', family: 'Molidae', class_name: 'Teleostei', sensitive: false, occurrences: 12, vernacular: 'poisson-lune'}]});
  if (u.pathname === `/taxo/taxa/${U}`) return json({id: U, aphia_id: 127405, scientific_name: 'Mola mola', rank: 'Species', status: 'accepted', vernaculars: [{name: 'ocean sunfish', language: 'English'}, {name: 'poisson-lune', language: 'French'}], classification: [{rank: 'Kingdom', name: 'Animalia'}], synonyms: [{}, {}], habitat: {marine: true, brackish: false}, occurrences: 12, obis_total_records: 4321, occurrence_stats: {depth_min_m: 0, depth_max_m: 480, year_min: 1950, year_max: 2024, datasets: [{id: 'd', title: 'Jeu A', records: 7}]}, provenance: {worms: {url: 'https://www.marinespecies.org/aphia.php?p=taxdetails&id=127405', fetched_at: '2026-11-16T09:00:00Z'}, obis: {url: 'https://obis.org/taxon/127405'}}, limits: ['Une occurrence atteste une présence observée et publiée, pas une abondance.']});
  if (u.pathname === `/taxo/taxa/${U}/occurrences`) return json({type: 'FeatureCollection', features: [{geometry: {type: 'Point', coordinates: [-4.5, 5.2]}}, {geometry: {type: 'Point', coordinates: ['x', 1]}}], meta: {total_stored: 12, blurred: false}});
  if (u.pathname === '/obis/broken') { res.writeHead(500); return res.end(); }
  res.writeHead(404); res.end();
});

let base, srv;
test.after(() => { srv && srv.close(); fake.close(); });
test.before(async () => {
  await new Promise(r => fake.listen(0, r));
  const fp = fake.address().port;
  process.env.WORMS_API = `http://127.0.0.1:${fp}/worms`;
  process.env.OBIS_API = `http://127.0.0.1:${fp}/obis`;
  process.env.TAXONOMIA_API = `http://127.0.0.1:${fp}/taxo`;
  process.env.INAT_API = `http://127.0.0.1:${fp}/inat`;
  const {server} = require('../server.js');
  await new Promise(r => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  srv = server;
});
const get = async p => { const r = await fetch(base + p); return {status: r.status, body: r.headers.get('content-type').includes('json') ? await r.json() : await r.text()}; };

test('catalogue : seules les espèces, avec noms communs et statut UICN reçus', async () => {
  const {status, body} = await get('/api/catalogue?groupe=poissons&zone=golfe-de-guinee');
  assert.equal(status, 200);
  assert.equal(body.especes.length, 1);
  const e = body.especes[0];
  assert.deepEqual([e.id, e.nom_scientifique, e.nom_fr, e.uicn, e.occurrences_obis], [127405, 'Mola mola', 'Poisson-lune', 'VU', 4321]);
  const q = calls.find(c => c.startsWith('/obis/checklist?taxonid=10194%2C10193'));
  assert.ok(q, 'les deux groupes de poissons sont demandés à OBIS');
  assert.ok(q.includes('geometry=POLYGON'), 'la zone est transmise');
});

test('fiche : WoRMS + OBIS, sans champ inventé', async () => {
  const {status, body} = await get('/api/espece/127405');
  assert.equal(status, 200);
  assert.equal(body.nom_fr, 'Poisson-lune');
  assert.deepEqual(body.milieux, ['marin']);
  assert.equal(body.uicn, 'VU');
  assert.equal(body.classification.length, 2);
  assert.equal(body.occurrences_obis, 4321);
});

test('fiche absente de WoRMS : 404 explicite', async () => {
  const {status, body} = await get('/api/espece/1');
  assert.equal(status, 404);
  assert.match(body.erreur, /introuvable/);
});

test('recherche : espèces acceptées uniquement, sans doublon', async () => {
  const {body} = await get('/api/recherche?q=mola');
  assert.equal(body.especes.length, 1);
  assert.equal(body.especes[0].nom_fr, 'Poisson-lune');
  assert.equal((await get('/api/recherche?q=a')).status, 400);
});

test("l'application est servie et les chemins hors du dossier sont refusés", async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.body, /OCEANOVA/);
  const bad = await fetch(base + '/..%2f..%2fserver.js');
  assert.ok(bad.status === 403 || (await bad.text()).includes('<!DOCTYPE html>'));
});

test('cache : un second appel ne rappelle pas la source', async () => {
  const before = calls.length;
  await get('/api/espece/127405');
  assert.equal(calls.length, before);
});

test('TAXONOMIA : catalogue du laboratoire relayé par le serveur', async () => {
  const {status, body} = await get('/api/labo/especes?q=mola');
  assert.equal(status, 200);
  assert.equal(body.total, 1);
  assert.equal(body.especes[0].nom_commun, 'poisson-lune');
});

test('TAXONOMIA : fiche avec profondeurs, années, nom français et points valides seulement', async () => {
  const {status, body} = await get('/api/labo/espece/11111111-2222-3333-4444-555555555555');
  assert.equal(status, 200);
  assert.equal(body.nom_fr, 'poisson-lune');
  assert.deepEqual(body.profondeur, {min: 0, max: 480});
  assert.deepEqual(body.carte.points, [[-4.5, 5.2]]);
  assert.equal(body.synonymes, 2);
  assert.equal((await get('/api/labo/espece/pas-un-uuid')).status, 404);
});

test('TAXONOMIA en veille (429) : le serveur patiente et réessaie', async () => {
  const {status, body} = await get('/api/labo/especes?q=eveil');
  assert.equal(status, 200);
  assert.equal(body.total, 1);
  assert.equal(wakeHits, 3);
});

test('groupes élargis : nom ambigu résolu par la fiche acceptée, noms introuvables ignorés', async () => {
  const {status} = await get('/api/catalogue?groupe=oiseaux');
  assert.equal(status, 200);
  assert.ok(calls.some(c => c.startsWith('/obis/checklist?taxonid=1836')), 'Aves -> 1836');
  const p = await get('/api/catalogue?groupe=poissons&page=5000');
  assert.equal(p.body.page, 999);
  const sante = await get('/api/sante');
  assert.equal(sante.body.groupes.cnidaires, 'Coraux et méduses');
});

test('totaux : nombre d’espèces par groupe et total', async () => {
  const {status, body} = await get('/api/totaux');
  assert.equal(status, 200);
  const ok = body.groupes.filter(g => g.especes === 1000);
  assert.ok(ok.length >= 5, 'groupes résolus comptés');
  assert.ok(body.groupes.length >= 5);
});

test('photos : licences libres seulement, crédit conservé, hôtes d’images contrôlés', async () => {
  const a = await get('/api/photos?nom=Mola%20mola&galerie=1');
  assert.equal(a.status, 200);
  assert.equal(a.body.photos.length, 2, 'doublon et hôte inconnu écartés');
  assert.equal(a.body.photos[0].licence, 'CC BY-NC');
  assert.match(a.body.photos[0].credit, /Ana/);
  assert.equal(a.body.photos[1].grande, 'https://inaturalist-open-data.s3.amazonaws.com/photos/2/large.jpg');
  const b = await get('/api/photos?nom=Gadus%20morhua');
  assert.equal(b.body.photos.length, 0, 'tous droits réservés : refusée');
  assert.equal((await get('/api/photos?nom=<script>')).status, 400);
});

test('espèces protégées : liste rouge OBIS, tous groupes confondus', async () => {
  const {status, body} = await get('/api/protegees?groupe=tous&zone=cote-d-ivoire');
  assert.equal(status, 200);
  assert.equal(body.liste_rouge, true);
  assert.deepEqual(body.especes.map(e => e.uicn), ['CR', 'VU']);
  assert.ok(calls.some(c => c.startsWith('/obis/checklist/redlist?taxonid=') && c.includes('geometry=')));
  const tot = await get('/api/totaux');
  assert.equal(tot.body.total_liste_rouge, 12);
});

test('quiz du jour : 5 questions réelles, identiques pour une même date', async () => {
  const a = await get('/api/quiz?date=' + new Date().toISOString().slice(0, 10));
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.questions.length, 5);
  for (const q of a.body.questions) {
    assert.ok(q.question && q.explication && q.espece.nom_scientifique);
    assert.ok(q.choix.length >= 2 && q.reponse >= 0 && q.reponse < q.choix.length);
    assert.equal(new Set(q.choix).size, q.choix.length, 'choix en double : ' + q.choix);
  }
  const uicn = a.body.questions.find(q => q.type === 'uicn');
  assert.ok(['En danger critique', 'En danger', 'Vulnérable', 'Quasi menacé'].includes(uicn.choix[uicn.reponse]));
  const b = await get('/api/quiz?date=' + new Date().toISOString().slice(0, 10));
  assert.deepEqual(b.body, a.body);
  const z = await get('/api/quiz?date=1999-01-01');
  assert.equal(z.body.date, new Date().toISOString().slice(0, 10));
});

test('ordre alphabétique : liste complète triée A→Z puis découpée en pages', async () => {
  const {status, body} = await get('/api/protegees?groupe=tous&zone=monde&tri=az');
  assert.equal(status, 200);
  assert.equal(body.tri, 'az');
  const noms = body.especes.map(e => e.nom_scientifique);
  assert.deepEqual(noms, noms.slice().sort((a, b) => a.localeCompare(b, 'fr', {sensitivity: 'base'})));
  assert.equal(body.total_especes, 12);
  assert.ok(body.especes[0].nom_fr, 'noms communs ajoutés à la page');
});

test('vidéo d\'accueil : servie par morceaux (Range), sans piste son', async () => {
  const r = await fetch(base + '/media/accueil.mp4', {headers: {range: 'bytes=0-99'}});
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.match(r.headers.get('content-range'), /^bytes 0-99\/\d+$/);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
  const full = await fetch(base + '/media/accueil.mp4', {method: 'HEAD'});
  assert.equal(full.status, 200); assert.equal(full.headers.get('accept-ranges'), 'bytes');
});
