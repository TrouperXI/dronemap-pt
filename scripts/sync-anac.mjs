// Corre no PC (tarefa agendada do Windows): descarrega as zonas da ANAC com a tua ligação e envia-as para o GitHub.
// Isto existe porque a ANAC recusa (HTTP 403) os pedidos vindos dos servidores do GitHub.
// O workflow usa estes ficheiros (data-anac/) quando não consegue descarregar da ANAC.
//   node scripts/sync-anac.mjs
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://dnt.anac.pt/index.php?action=download-json';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data-anac');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const logFile = path.join(root, 'sync-anac.log');
const log = (m) => { const l = `[${new Date().toLocaleString('pt-PT')}] ${m}`; console.log(l); appendFileSync(logFile, l + '\n'); };

process.on('uncaughtException', (e) => { log('ERRO: ' + e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { log('ERRO: ' + (e && e.message)); process.exit(1); });

const res = await fetch(SOURCE, { headers: { 'user-agent': 'DroneMap-PT (app pessoal de consulta)' }, signal: AbortSignal.timeout(120000) });
if (!res.ok) throw new Error(`ANAC respondeu HTTP ${res.status}`);
const text = await res.text();
const json = JSON.parse(text);
const n = Array.isArray(json.features) ? json.features.length : 0;
if (n < 100) throw new Error(`Dados suspeitos: só ${n} zonas (esperadas ~360)`);

await mkdir(dir, { recursive: true });
const read = (f) => readFile(path.join(dir, f), 'utf8').catch(() => null);
const oldZones = await read('zones.json'), oldMeta = JSON.parse((await read('meta.json')) || 'null');
// Compara só as zonas: o ficheiro da ANAC traz a data de emissão = hora do download, que mudava sempre.
const sameZones = (a) => { try { return JSON.stringify(JSON.parse(a).features) === JSON.stringify(json.features); } catch { return false; } };
const changed = !oldZones || !sameZones(oldZones);
const ageH = oldMeta ? (Date.now() - Date.parse(oldMeta.fetchedAt)) / 36e5 : Infinity;
// Sem alterações: só renova a data uma vez por dia (para a app não dizer que os dados estão antigos).
if (!changed && ageH < 20) { log(`Sem alterações (${n} zonas, verificado há ${ageH.toFixed(1)} h).`); process.exit(0); }

await writeFile(path.join(dir, 'zones.json'), text);
await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), count: n, issued: json.metadata?.issued ?? null }));
git('add', 'data-anac');
if (!git('status', '--porcelain', 'data-anac')) { log('Nada para enviar.'); process.exit(0); }
git('commit', '-q', '-m', changed ? `Dados ANAC atualizados (${n} zonas)` : 'Dados ANAC verificados (sem alterações)');
try { git('pull', '--rebase', '--autostash', '-q'); } catch { /* o push abaixo diz se falhou */ }
git('push', '-q');
log(`${changed ? 'Zonas alteradas' : 'Verificação diária'}: ${n} zonas enviadas para o GitHub.`);
