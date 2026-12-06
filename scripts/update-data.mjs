// Descarrega as zonas oficiais da ANAC para public/zones.json e escreve public/meta.json.
// Usado pelo workflow de publicação (e corre localmente com: node scripts/update-data.mjs).
// Falha de propósito (exit 1) se os dados parecerem inválidos, para nunca publicar um mapa vazio.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://dnt.anac.pt/index.php?action=download-json';
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const res = await fetch(SOURCE, {
  headers: { 'user-agent': 'DroneMap-PT (app pessoal de consulta)' },
  signal: AbortSignal.timeout(60000),
});
if (!res.ok) throw new Error(`ANAC respondeu HTTP ${res.status}`);
const text = await res.text();
const json = JSON.parse(text);
const n = Array.isArray(json.features) ? json.features.length : 0;
if (n < 100) throw new Error(`Dados suspeitos: só ${n} zonas (esperadas ~360)`);

await mkdir(out, { recursive: true });
await writeFile(path.join(out, 'zones.json'), text);
await writeFile(path.join(out, 'meta.json'), JSON.stringify({
  fetchedAt: new Date().toISOString(), count: n, issued: json.metadata?.issued ?? null,
}));
console.log(`OK: ${n} zonas guardadas em public/`);
