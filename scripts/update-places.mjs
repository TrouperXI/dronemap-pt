// Gera public/places.json: locais interessantes de Portugal (OpenStreetMap, via Overpass).
// Só volta a pedir ao Overpass quando a lista publicada tem mais de 7 dias (a pesquisa é pesada).
// Se o Overpass falhar, fica a lista publicada ou a que está no repositório: nunca faz falhar a publicação.
//   node scripts/update-places.mjs           (usa a lista publicada se for recente)
//   node scripts/update-places.mjs --force   (pede sempre ao Overpass)
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../public/places.json', import.meta.url);
const SITE = process.env.SITE_URL || 'https://trouperxi.github.io/dronemap-pt';
const HEADERS = { 'user-agent': 'DroneMap-PT/1.0 (lista de locais)' };
const QUERY = `[out:json][timeout:180];area["ISO3166-1"="PT"][admin_level=2]->.pt;(
nwr(area.pt)[tourism=viewpoint];
nwr(area.pt)[natural~"^(beach|peak|cliff|cape|arch)$"][name];
nwr(area.pt)[waterway~"^(waterfall|dam)$"][name];
nwr(area.pt)[man_made~"^(lighthouse|windmill|watermill)$"][name];
nwr(area.pt)[historic~"^(castle|fort|ruins|archaeological_site|aqueduct|monastery)$"][name];
);out center tags;`;

// Os códigos têm de coincidir com PLACE_KINDS em public/app.js
function kindOf(t) {
  if (t.natural === 'beach') return 'praia';
  if (t.waterway === 'waterfall') return 'cascata';
  if (t.man_made === 'lighthouse') return 'farol';
  if (t.historic === 'castle' || t.historic === 'fort') return 'castelo';
  if (t.tourism === 'viewpoint') return 'miradouro';
  if (t.waterway === 'dam') return 'barragem';
  if (t.man_made === 'windmill' || t.man_made === 'watermill') return 'moinho';
  if (['peak', 'cliff', 'cape', 'arch'].includes(t.natural)) return 'natureza';
  return 'ruinas';
}

function build(elements) {
  const seen = new Map(), places = [];
  for (const e of elements) {
    const t = e.tags || {};
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (lat == null || lon == null || t.access === 'private' || t.access === 'no' || t.military) continue;
    const kind = kindOf(t), name = (t.name || '').trim();
    // o mesmo sítio aparece muitas vezes como ponto e como área: junta repetidos a menos de ~200 m
    const key = `${kind}|${name.toLowerCase()}`;
    const near = (seen.get(key) || []).some(([a, o]) => Math.abs(a - lat) < 0.002 && Math.abs(o - lon) < 0.0025);
    if (near) continue;
    seen.set(key, [...(seen.get(key) || []), [lat, lon]]);
    places.push([name, +lat.toFixed(5), +lon.toFixed(5), kind]);
  }
  return places;
}

async function published() {
  try {
    const r = await fetch(`${SITE}/places.json`, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    const j = await r.json();
    return j.places?.length > 5000 ? j : null;
  } catch { return null; }
}

async function overpass() {
  for (let i = 1; i <= 4; i++) {
    try {
      const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: HEADERS, body: new URLSearchParams({ data: QUERY }), signal: AbortSignal.timeout(240000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j.remark) throw new Error(j.remark); // resposta incompleta
      const places = build(j.elements);
      if (places.length <= 5000) throw new Error(`só ${places.length} locais`);
      return { fetchedAt: new Date().toISOString(), places };
    } catch (err) {
      console.warn(`Overpass, tentativa ${i}: ${err.message}`);
      if (i < 4) await new Promise((ok) => setTimeout(ok, 30000));
    }
  }
  return null;
}

const force = process.argv.includes('--force');
const local = () => readFile(OUT, 'utf8').then(JSON.parse).catch(() => null);
const old = force ? null : (await published()) || (await local());
const fresh = old && Date.now() - Date.parse(old.fetchedAt) < 7 * 864e5;
const data = fresh ? old : (await overpass()) || old;
if (data) {
  await writeFile(OUT, JSON.stringify(data));
  console.log(`${data.places.length} locais (${data.fetchedAt})`);
} else console.warn('Sem lista nova: fica a que está no repositório.');
