// Descarrega as zonas oficiais da ANAC para public/zones.json e escreve public/meta.json.
// Usado pelo workflow de publicação (e corre localmente com: node scripts/update-data.mjs).
// Nunca publica um mapa vazio: se os dados novos parecerem inválidos, ou a ANAC estiver inacessível,
// mantém a última cópia boa já publicada (a app avisa quando os dados têm 3 ou mais dias).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://dnt.anac.pt/index.php?action=download-json';
const SITE = process.env.SITE_URL || 'https://trouperxi.github.io/dronemap-pt';
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; DroneMap-PT personal viewer)',
  accept: 'application/json, */*',
};

const describe = (err) => [err.message, err.cause && (err.cause.code || err.cause.message)].filter(Boolean).join(' / ');

async function fromAnac() {
  let last;
  for (let i = 1; i <= 3; i++) {
    try {
      const res = await fetch(SOURCE, { headers: HEADERS, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`ANAC respondeu HTTP ${res.status}`);
      const text = await res.text();
      const json = JSON.parse(text);
      const n = Array.isArray(json.features) ? json.features.length : 0;
      if (n < 100) throw new Error(`Dados suspeitos: só ${n} zonas (esperadas ~360)`);
      return { text, meta: { fetchedAt: new Date().toISOString(), count: n, issued: json.metadata?.issued ?? null } };
    } catch (err) {
      last = err;
      console.warn(`ANAC, tentativa ${i}: ${describe(err)}`);
      if (i < 3) await new Promise((ok) => setTimeout(ok, 15000));
    }
  }
  throw last;
}

await mkdir(out, { recursive: true });
try {
  const { text, meta } = await fromAnac();
  await writeFile(path.join(out, 'zones.json'), text);
  await writeFile(path.join(out, 'meta.json'), JSON.stringify(meta));
  console.log(`OK: ${meta.count} zonas guardadas em public/`);
} catch (err) {
  // Mantém a última cópia boa publicada (com a data antiga, para a app avisar que está desatualizada).
  console.warn(`::warning::Não consegui atualizar os dados da ANAC: ${describe(err)}`);
  // 1.º: a cópia que o PC envia para data-anac/ (scripts/sync-anac.mjs); 2.º: a que está publicada no site.
  const mirror = path.join(out, '..', 'data-anac');
  let zonesText, metaText;
  try { [zonesText, metaText] = await Promise.all([readFile(path.join(mirror, 'zones.json'), 'utf8'), readFile(path.join(mirror, 'meta.json'), 'utf8')]); } catch { /* sem cópia do PC */ }
  if (!zonesText) {
    const [z, m] = await Promise.all([fetch(`${SITE}/zones.json`), fetch(`${SITE}/meta.json`)]).catch(() => []);
    if (!z || !z.ok || !m || !m.ok) throw err; // sem cópia anterior: falha (não se publica um site sem dados)
    [zonesText, metaText] = [await z.text(), await m.text()];
  }
  await writeFile(path.join(out, 'zones.json'), zonesText);
  await writeFile(path.join(out, 'meta.json'), metaText);
  await writeFile(path.join(out, 'anac-erro.json'), JSON.stringify({ quando: new Date().toISOString(), erro: describe(err) }));
  console.log('Mantida a última cópia publicada dos dados da ANAC.');
}
