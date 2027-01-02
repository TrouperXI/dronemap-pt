'use strict';

const initialHash = location.hash.slice(1); // lido já, antes de o mapa o reescrever

/* ---------- utilitários ---------- */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pt = (a) => (Array.isArray(a) ? (a.find((x) => x.lang === 'PT') || a[0] || {}).text || '' : a || '');
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const fmtDate = (ms) => new Date(ms).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

const TYPES = {
  PROHIBITED:        { label: 'Proibido',            rank: 4, color: '#d62839' },
  REQ_AUTHORIZATION: { label: 'Requer autorização',  rank: 3, color: '#f77f00' },
  OBSTACLE:          { label: 'Só até ao obstáculo', rank: 2.5, color: '#d99a00' },
  CONDITIONAL:       { label: 'Condicionado',        rank: 2, color: '#e9c46a' },
  NO_RESTRICTION:    { label: 'Sem restrição',         rank: 1, color: '#8d99ae' },
};
const REASONS = { NATURE: 'Natureza', AIR_TRAFFIC: 'Tráfego aéreo', EMERGENCY: 'Emergência', SENSITIVE: 'Segurança', OTHER: 'Outro' };

/* ---------- geometria ---------- */
function circleRing([lon, lat], radius, n = 96) {
  const R = 6371008.8, d = radius / R, p = (lat * Math.PI) / 180, l = (lon * Math.PI) / 180, ring = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const p2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(t));
    const l2 = l + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(p2));
    ring.push([(l2 * 180) / Math.PI, (p2 * 180) / Math.PI]);
  }
  ring.push(ring[0]);
  return ring;
}
function inRing(x, y, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const inPoly = (x, y, poly) => inRing(x, y, poly[0]) && !poly.slice(1).some((h) => inRing(x, y, h));
function distToPoly(lng, lat, poly) { // metros até à fronteira do polígono
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110574;
  let best = Infinity;
  for (const ring of poly) {
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - lng) * kx, ay = (ring[i - 1][1] - lat) * ky;
      const dx = (ring[i][0] - lng) * kx - ax, dy = (ring[i][1] - lat) * ky - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

/* ---------- dados ---------- */
let zones = [];
function buildZone(f) {
  const p = f.properties, g = f.geometry || {};
  let polys;
  if (g.type === 'Polygon') polys = [g.coordinates];
  else if (g.type === 'MultiPolygon') polys = g.coordinates;
  else if (g.type === 'Point' && g.extent && g.extent.radius) polys = [[circleRing(g.coordinates, g.extent.radius)]];
  else return null;
  let w = 180, s = 90, e = -180, n = -90;
  for (const poly of polys) for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const ext = p.extendedProperties || {};
  const rawType = TYPES[p.type] ? p.type : 'NO_RESTRICTION', msg = norm(pt(p.message));
  // Quando a mensagem oficial contradiz o tipo da ANAC, manda o que a mensagem diz (o tipo original fica em 'Mais detalhes').
  let type = rawType;
  if (/todos os voos proibidos na categoria aberta|no fly zone|^interdito/.test(msg)) type = 'PROHIBITED';
  else if (rawType === 'PROHIBITED' && /carecem? de autoriza/.test(msg)) type = 'REQ_AUTHORIZATION';
  return {
    id: p.identifier, name: pt(p.name), type, rawType,
    reasons: (p.reason || []).map((r) => REASONS[r] || r), message: pt(p.message),
    authority: (p.zoneAuthority || [])[0] || null, notam: ext.notam_inf || '', temporary: !!ext.notam_inf,
    layer: g.layer || null, polys, bbox: [w, s, e, n],
    periods: (p.limitedApplicability || []).map((a) => [Date.parse(a.startDateTime), Date.parse(a.endDateTime)]),
  };
}
function activeOn(z, dayStr) {
  if (!z.periods.length) return true;
  const a = new Date(dayStr + 'T00:00:00').getTime(), b = a + 86400000;
  return z.periods.some(([s, e]) => (isNaN(s) || s < b) && (isNaN(e) || e > a));
}
// Zona "Condições nacionais" (PT00003): cobre o país todo, é um aviso geral e não uma zona local.
const isNational = (z) => z.bbox[2] - z.bbox[0] > 10;
// Altura de voo escolhida (m). Zonas com "até X m SFC" passam a exigir autorização acima de X.
// Altura máxima (m) sem autorização que a zona permite: 0 = nunca; 120 = a zona não limita a altura.
const zoneLimit = (z) => z.type === 'PROHIBITED' ? 0 : freeHeight(z) != null ? freeHeight(z) : z.type === 'REQ_AUTHORIZATION' ? 0 : 120;
// Para a altura escolhida: FREE (verde) = zona com limite que ainda permite essa altura; BLOCK (vermelho) = exige autorização a essa altura.
const altClass = (z) => { const l = zoneLimit(z); return l < altSel ? (obstacleOnly(z) ? 'OBST' : 'BLOCK') : l < 120 ? 'FREE' : null; };
let altSel = null; // altura escolhida nos botões (null = todas as zonas)
const flightH = () => altSel || 120;
const activeZones = () => zones.filter((z) => !isNational(z) && activeOn(z, $('#day').value));
const nationalNote = () => (zones.find(isNational) || {}).message || '';

/* ---------- explicação em linguagem simples ---------- */
function explain(z) {
  const m = norm(z.message);
  let r;
  if ((r = m.match(/reserva \(no fly zone\).*contatar a (\w+)/)))
    return `Reserva temporária de espaço aéreo (NOTAM): voos de UAS proibidos durante o período indicado. Para mais informação contacta ${r[1].toUpperCase()}.`;
  if (/todos os voos proibidos na categoria aberta/.test(m))
    return 'Na categoria aberta o voo é proibido aqui. Só com autorização expressa da ANAC (categoria específica) — contacta a ANAC (contacto abaixo).';
  if (/todas as categorias.*autoriza.*aan/.test(m))
    return 'Todos os voos, em qualquer categoria, precisam de autorização da AAN (Autoridade Aeronáutica Nacional).';
  if (/ate a altura obstaculo raio ?75m\.? se acima autorizacao/.test(m)) {
    const who = (z.message.match(/autoriza\S* (.+?)\.?$/i) || [, 'entidade indicada'])[1].replace(/Aerodromo/g, 'Aeródromo');
    return `Sem autorização só podes voar até à altura do obstáculo natural ou artificial mais próximo, num raio de 75 m do drone, e sem sobrevoar a própria infraestrutura (pista/aeródromo/heliporto). Para voar mais alto, ou fora destas condições, precisas de autorização de: ${who}.`;
  }
  if ((r = m.match(/ate (\d+) ?m ?sfc ou obstaculo raio ?75m/)))
    return `Sem autorização podes voar até ${r[1]} m acima do solo. Se houver, num raio de 75 m do drone, um obstáculo (natural ou artificial) mais alto que ${r[1]} m, podes subir até à altura desse obstáculo. Acima disso é preciso autorização da ANAC. O drone tem de indicar a altura de voo em tempo real; sem essa função não podes voar acima do obstáculo mais próximo num raio de 75 m. (Regra das áreas de proteção do aeródromo, aplicável durante o seu horário de funcionamento.)`;
  if (/zona de protecao especial para aves/.test(m))
    return 'Zona de Proteção Especial para aves: é proibido perturbar as aves. Mais informação junto do ICNF.';
  if ((r = m.match(/consultar a pagina web d[oa] (.+?)\.?$/))) {
    const who = r[1].toUpperCase();
    return z.type === 'PROHIBITED' ? `Voo proibido. Os pormenores estão na página de ${who}.`
      : z.type === 'REQ_AUTHORIZATION' ? `Requer autorização de ${who}. A página dessa entidade explica como pedir.`
      : `As regras locais estão na página de ${who} — consulta-a antes de voar.`;
  }
  if (/restricoes de acordo com as areas publicadas/.test(m))
    return 'Esta é a zona geral do aeródromo e não tem regras próprias. As regras estão nas zonas mais pequenas lá dentro (área proibida, área 1, 2 ou 3). Se o teu ponto estiver numa delas, ela aparece nesta lista.';
  if (/^carece de autoriza/.test(m))
    return 'Requer autorização da entidade responsável, exceto em áreas não abrangidas por regimes de proteção.';
  if (/^interdito/.test(m))
    return /fora dos perimetros urbanos/.test(m) ? 'Voo proibido fora dos perímetros urbanos (dentro deles esta regra não se aplica), segundo o diploma da mensagem oficial.'
      : /exceto em areas nao abrangidas/.test(m) ? 'Voo proibido, exceto em áreas não abrangidas por regimes de proteção, segundo o diploma da mensagem oficial.'
      : 'Voo interdito segundo o diploma indicado na mensagem oficial.';
  return '';
}

// Zonas "até à altura do obstáculo (raio 75 m)": sem número fixo; só podes voar até à altura de um obstáculo próximo.
const obstacleOnly = (z) => /ate a altura obstaculo raio/.test(norm(z.message));
// Classe visual da zona (mapa, cartão, legenda): as de "só obstáculo" têm cor própria, diferente de "autorização necessária".
const zoneClass = (z) => z.type !== 'PROHIBITED' && obstacleOnly(z) && freeHeight(z) == null ? 'OBSTACLE' : z.type;
// Altura máxima (m) permitida sem autorização, quando a mensagem oficial a indica.
function freeHeight(z) {
  const r = norm(z.message).match(/ate (\d+) ?m ?sfc/);
  return r ? Number(r[1]) : null;
}

/* ---------- análise de um ponto ---------- */
function analyse(lng, lat) {
  const inside = [], near = [], pad = 0.006;
  for (const z of activeZones()) {
    const [w, s, e, n] = z.bbox;
    const k = pad / Math.cos((lat * Math.PI) / 180);
    if (lng < w - k || lng > e + k || lat < s - pad || lat > n + pad) continue;
    if (z.polys.some((poly) => inPoly(lng, lat, poly))) inside.push(z);
    else {
      const d = Math.min(...z.polys.map((poly) => distToPoly(lng, lat, poly)));
      if (d <= 500) near.push({ z, d });
    }
  }
  const byRank = (a, b) => TYPES[b.type].rank - TYPES[a.type].rank || a.name.localeCompare(b.name);
  inside.sort(byRank);
  near.sort((a, b) => a.d - b.d);
  return { inside, near };
}

/* ---------- render do resultado ---------- */
// Aviso curto para zonas que não limitam a altura mas têm algo a ler.
function notice(z) {
  const m = norm(z.message);
  if (/protecao especial para aves/.test(m)) return 'Proibido perturbar as aves';
  if (/areas publicadas/.test(m)) return 'Zona geral do aeródromo, sem regras próprias';
  if (/pagina web/.test(m)) return 'Regras locais: lê o cartão';
  return z.type === 'CONDITIONAL' ? 'Tem condições: lê o cartão' : 'Lê o cartão';
}
const isUmbrella = (z) => /areas publicadas/.test(norm(z.message));
const hasException = (z) => /fora dos perimetros urbanos|exceto/.test(norm(z.message));
// Aviso a mostrar no cabeçalho do cartão (zonas que não limitam a altura, ou proibições com exceções).
function cardNotice(z) {
  if (isUmbrella(z)) return '';
  if (z.type === 'NO_RESTRICTION' || (z.type === 'CONDITIONAL' && freeHeight(z) == null)) return notice(z);
  return hasException(z) ? 'Com exceções: lê o cartão' : '';
}
function verdictFor(inside) {
  // Altura máxima a que podes voar SEM pedir autorização neste ponto (120 m = limite geral).
  const GENERAL = 120;
  const hasExc = hasException;
  const limOf = (z) => z.type === 'PROHIBITED' ? 0 : freeHeight(z) != null ? freeHeight(z) : obstacleOnly(z) ? 1 : z.type === 'REQ_AUTHORIZATION' ? 0 : GENERAL;
  const lines = inside.map((z) => ({ z, lim: limOf(z) })).filter((x) => x.lim < GENERAL).sort((a, b) => a.lim - b.lim)
    .map(({ z, lim }) => ({ lim, z, text: z.name }));
  const minLim = lines.length ? lines[0].lim : null;
  const decisive = lines.filter((l) => l.lim === minLim);
  decisive.forEach((l) => { if (hasExc(l.z)) l.text += ' · com exceções (ver cartão)'; });
  // máximo numérico entre as zonas que não são "só obstáculo"
  const nums = inside.filter((z) => limOf(z) > 1 && limOf(z) < GENERAL).map(limOf);
  const h = minLim === 0 ? 0 : nums.length ? Math.min(...nums) : GENERAL;
  const obstacle = minLim === 1;
  // zonas "sem restrição" ou condicionadas sem número: livre até 120 m, mas há algo a ler no cartão
  const notes = inside.filter((z) => limOf(z) >= GENERAL);
  const kinds = [...new Set(notes.map(notice))];
  return {
    lines: decisive.slice(0, 2), more: Math.max(0, decisive.length - 2), ids: new Set(decisive.map((l) => l.z.id)),
    h, obstacle, proh: minLim === 0 && decisive.some((l) => l.z.type === 'PROHIBITED'),
    check: !lines.length && notes.length > 0, kinds, calm: notes.length > 0 && notes.every(isUmbrella),
  };
}
const I = (d) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  PROHIBITED: I('<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>'),
  REQ_AUTHORIZATION: I('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>'),
  CONDITIONAL: I('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>'),
  NO_RESTRICTION: I('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>'),
  OBSTACLE: I('<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>'),
  NONE: I('<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>'),
  alt: I('<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/>'),
  cal: I('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  org: I('<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5"/>'),
  mail: I('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'),
  phone: I('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>'),
  web: I('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'),
  book: I('<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2zM4 19V5"/>'),
  doc: I('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/>'),
  focus: I('<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/>'),
  building: I('<path d="M5 21V5l9-2v18M14 8h5v13M3 21h18M8 8h2M8 12h2M8 16h2"/>'),
  up: I('<path d="M12 20V5M6 11l6-6 6 6"/>'),
  route: I('<path d="M3 11l18-8-8 18-2-8z"/>'),
  street: I('<circle cx="12" cy="5" r="2.5"/><path d="M12 9v6m-4-4l4 1 4-1M9 21l3-6 3 6"/>'),
  height: I('<path d="M12 3v18M7 7l5-4 5 4M7 17l5 4 5-4"/>'),
};
function steps(z) {
  const f = freeHeight(z);
  const rows = f != null
    ? [['up', `Até ${f} m: livre`, 'acima do solo'], ['focus', 'Obstáculo mais alto num raio de 75 m?', 'Se houver, sobes até à altura dele'], ['building', 'Acima disso: autorização', 'da ANAC']]
    : [['focus', 'Olha à tua volta: 75 m', 'em todas as direções'], ['building', 'Vê o obstáculo mais alto', 'árvore, prédio, torre…'], ['up', 'Essa é a tua altura máxima', 'acima dela: autorização']];
  return `<ol class="steps">${rows.map(([ic, t, sub], i) => `<li><span class="steps__n">${i + 1}</span><div><b>${esc(t)}</b><small>${esc(sub)}</small></div>${ICONS[ic]}</li>`).join('')}</ol>`;
}
const shortAuth = (z) => (z.authority && pt(z.authority.name) ? pt(z.authority.name).split(' - ')[0].trim() : '');
function zoneCard(z) {
  const cls = zoneClass(z);
  const t = TYPES[cls], a = z.authority, L = z.layer;
  const ex = explain(z);
  const fact = (ic, label, val) => `<div class="fact">${ICONS[ic]}<div><small>${label}</small><b>${val}</b></div></div>`;
  const facts = [];
  const per = z.periods[0];
  if (z.temporary && per) facts.push(fact('cal', 'Validade', esc(`${fmtDate(per[0])} → ${fmtDate(per[1])}`)));
  const contacts = [];
  if (a) {
    const phone = a.phone ? String(a.phone).replace(/\D/g, '') : '';
    if (a.email) contacts.push(`<a class="chip" href="mailto:${esc(a.email)}">${ICONS.mail}${esc(a.email)}</a>`);
    if (phone) contacts.push(`<a class="chip" href="tel:+${esc(phone)}">${ICONS.phone}+${esc(phone)}</a>`);
    if (a.siteURL) contacts.push(`<a class="chip" href="${esc(a.siteURL)}" target="_blank" rel="noopener">${ICONS.web}${esc(a.siteURL.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>`);
  }
  const authName = a ? [pt(a.name), pt(a.service)].filter(Boolean).join(' — ') : '';
  return `<details class="zone zone--${cls}">
    <summary class="zone__head"><span class="zone__icon">${ICONS[cls]}</span>
      <div><h3>${esc(z.name)}</h3>
      <div class="badges"><span class="badge badge--${cls}">${t.label}</span>${z.reasons.map((r) => `<span class="badge">${esc(r)}</span>`).join('')}${z.temporary ? '<span class="badge badge--temp">Temporária · NOTAM</span>' : ''}</div>
      ${z.type === 'REQ_AUTHORIZATION' && cls !== 'OBSTACLE' ? `<div class="warnpill">${ICONS.CONDITIONAL}<span>${esc(shortAuth(z) || 'Necessita de autorização')}</span></div>` : ''}
      ${cardNotice(z) ? `<div class="warnpill">${ICONS.CONDITIONAL}<span>${esc(cardNotice(z))}</span></div>` : ''}</div>
      <span class="zone__chev">${I('<path d="M6 9l6 6 6-6"/>')}</span>
    </summary>
    ${obstacleOnly(z) || freeHeight(z) != null ? steps(z) : ''}
    ${ex ? `<p class="explain">${ICONS.book}<span>${esc(ex)}</span></p>` : ''}
    ${z.type === 'REQ_AUTHORIZATION' || z.type === 'PROHIBITED' ? `<div class="authority">${ICONS.org}<div><small>Pedir autorização a</small><b>${esc(authName)}</b></div></div>${contacts.length ? `<div class="chips">${contacts.join('')}</div>` : ''}` : ''}
    ${facts.length ? `<div class="facts">${facts.join('')}</div>` : ''}
    <details class="raw"><summary>${ICONS.doc}Mais detalhes</summary>
      ${z.type !== 'REQ_AUTHORIZATION' && z.type !== 'PROHIBITED' && authName ? `<p class="official"><b>Entidade:</b> ${esc(authName)}</p><div class="chips">${contacts.join('')}</div>` : ''}
      ${L ? `<p class="official"><b>A zona abrange:</b> ${esc(`${L.lower}–${L.upper} ${L.uom || 'm'} ${L.upperReference || ''}`)}</p>` : ''}
      ${z.message ? `<p class="official"><b>Mensagem oficial:</b> <q>${esc(z.message)}</q></p>` : ''}
      <p class="official"><b>Classificação ANAC:</b> Restrição ${esc(z.rawType)}${z.rawType !== z.type ? ' (a mensagem oficial indica ' + esc(TYPES[z.type].label.toLowerCase()) + ', por isso a app mostra assim)' : ''}${z.reasons.length ? ` · Razão ${esc(z.reasons.join(', '))}` : ''}</p>
      ${z.notam ? `<pre>${esc(z.notam)}</pre>` : ''}
    </details>
    <div class="zone__end"></div>
  </details>`;
}
function bannerHtml(v) {
  let cls, title, right;
  if (v.h === 0) { cls = v.proh ? 'red' : 'orange'; title = v.proh ? 'Voo proibido' : 'Autorização necessária'; right = '<b>0 m</b>'; }
  else if (v.obstacle) { cls = 'amber stripe'; title = 'Só até à altura do obstáculo'; right = v.h < 120 ? `<small>máximo</small><b>${v.h} m</b>` : `${ICONS.building}<small>altura do obstáculo</small>`; }
  else if (v.h < 120) { cls = 'amber'; title = `Livre até ${v.h} m`; right = `<b>${v.h} m</b>`; }
  else { cls = 'green'; title = 'Livre até 120 m'; right = '<b>120 m</b>'; }
  const sub = v.lines.length
    ? `<ul class="why">${v.lines.map((l) => `<li>${esc(l.text)}</li>`).join('')}${v.more > 0 ? `<li>+ ${v.more} zona${v.more > 1 ? 's' : ''}</li>` : ''}</ul>`
    : v.check && v.calm ? `<div class="strip__sub">${esc(v.kinds.join(' · '))}</div>` : v.check ? `<div class="strip__sub strip__warn">${ICONS.CONDITIONAL}<span>${esc(v.kinds.join(' · '))}</span></div>` : `<div class="strip__sub">Sem zonas neste ponto</div>`;
  const radius = v.obstacle ? '<div class="strip__sub">Conta o obstáculo mais alto num raio de 75 m</div>' : '';
  const who = v.h === 0 && !v.proh ? [...new Set(v.lines.map((l) => shortAuth(l.z)).filter(Boolean))].join(' / ') : '';
  const pill = who ? `<div class="strip__warn">${ICONS.CONDITIONAL}<span>${esc(who)}</span></div>` : '';
  return `<div class="strip strip--${cls}"><div class="strip__txt"><div class="strip__title">${esc(title)}</div>${sub}${radius}${pill}</div><div class="strip__alt">${right}</div></div>`;
}
function cardsHtml(inside, v) {
  // todas as zonas, cada uma recolhida; as que decidem o resultado vêm primeiro
  const first = inside.filter((z) => v.ids.has(z.id)), rest = inside.filter((z) => !v.ids.has(z.id));
  return [...first, ...rest].map(zoneCard).join('');
}
function renderResult(lng, lat) {
  const { inside, near } = analyse(lng, lat);
  const v = verdictFor(inside); // o resultado do ponto não depende do botão de altura (esse só filtra o mapa)
  const nearHtml = near.length
    ? `<div class="nearby"><h4>Zonas a menos de 500 m</h4><ul>${near.map(({ z, d }) => `<li><span class="dot" style="background:${TYPES[zoneClass(z)].color}"></span>${esc(z.name)} — ${TYPES[zoneClass(z)].label.toLowerCase()}, a ${fmtDist(d)}</li>`).join('')}</ul><p class="hint">O GPS e o mapa têm margem de erro: perto do limite de uma zona, trata-a como se já estivesses dentro.</p></div>`
    : '';
  $('#result').innerHTML = `${bannerHtml(v)}
    <p class="coords"><span>${lat.toFixed(5)}, ${lng.toFixed(5)}</span> <a class="sv" href="https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lng.toFixed(6)}" target="_blank" rel="noopener">${ICONS.route}Google Maps</a> <a class="sv" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lng.toFixed(6)}" target="_blank" rel="noopener">${ICONS.street}Street View</a></p>
    <details class="places"><summary>${ICONS.focus}Locais para voar aqui perto</summary><div></div></details>
    ${cardsHtml(inside, v)}${nearHtml}
`;
  const places = $('#result .places');
  places.addEventListener('toggle', () => {
    const box = places.querySelector('div');
    if (places.open && !box.dataset.done) { box.dataset.done = '1'; loadPlaces(box, lng, lat); }
  });
}

/* ---------- locais perto onde se pode voar ---------- */
const PLACE_RADIUS = 20000; // m
const PLACE_PAGE = 10;
// Códigos gerados por scripts/update-places.mjs (dados do OpenStreetMap)
const PLACE_KINDS = {
  praia: ['🏖️', 'Praia'], miradouro: ['🔭', 'Miradouro'], castelo: ['🏰', 'Castelo ou forte'], cascata: ['💧', 'Cascata'],
  natureza: ['⛰️', 'Serra e costa'], barragem: ['🌊', 'Barragem'], farol: ['🗼', 'Farol'], moinho: ['🌾', 'Moinho'], ruinas: ['🏛️', 'Património'],
};
let placesData = null;
async function allPlaces() {
  if (!placesData) {
    const r = await fetch('places.json');
    if (!r.ok) throw new Error(r.status);
    placesData = (await r.json()).places;
  }
  return placesData;
}
// Devolve a altura livre (m) se der para levantar voo sem pedir nada nem ter condições para ler; senão null.
function takeoffHeight(lng, lat) {
  const { inside, near } = analyse(lng, lat);
  const v = verdictFor(inside);
  if (v.h === 0 || v.obstacle || inside.some((z) => !isUmbrella(z) && cardNotice(z))) return null;
  // margem de erro: nada de zonas fechadas a menos de 100 m
  if (near.some(({ z, d }) => d <= 100 && (zoneLimit(z) === 0 || obstacleOnly(z)))) return null;
  return v.h;
}
async function flyablePlaces(lng, lat) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  return (await allPlaces())
    .map(([name, la, lo, kind]) => ({ name, lat: la, lon: lo, kind, dist: Math.hypot((lo - lng) * kx, (la - lat) * ky) }))
    .filter((p) => p.dist <= PLACE_RADIUS && PLACE_KINDS[p.kind])
    .sort((a, b) => a.dist - b.dist)
    .map((p) => ({ ...p, h: takeoffHeight(p.lon, p.lat) })).filter((p) => p.h != null);
}
// Foto do local (Wikimedia Commons): tirada perto E com o nome do local no título, para não mostrar outra coisa.
// Sem foto, fica o ícone do tipo.
const GENERIC = new Set('praia miradouro castelo forte fortim cascata barragem farol moinho moinhos serra monte cabo ponta santa santo nossa senhora ruinas fluvial torre convento mosteiro quinta fonte'.split(' '));
const photoCache = new Map();
function placePhoto(p) {
  const words = norm(p.name).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC.has(w));
  if (!words.length) return Promise.resolve(null);
  const key = `${p.lat},${p.lon}`;
  if (!photoCache.has(key)) {
    const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'geosearch', ggsnamespace: 6, ggscoord: `${p.lat}|${p.lon}`, ggsradius: 500, ggslimit: 50, prop: 'imageinfo', iiprop: 'url', iiurlwidth: 160 });
    photoCache.set(key, fetch(`https://commons.wikimedia.org/w/api.php?${q}`).then((r) => r.json()).then((j) => {
      const hit = Object.values((j.query && j.query.pages) || {}).sort((a, b) => a.index - b.index).find((x) => /\.jpe?g$/i.test(x.title) && words.every((w) => norm(x.title).includes(w)));
      return (hit && hit.imageinfo && hit.imageinfo[0].thumburl) || null;
    }).catch(() => { photoCache.delete(key); return null; }));
  }
  return photoCache.get(key);
}
async function loadPlaces(box, lng, lat) {
  const msg = (t) => { box.innerHTML = `<p class="hint">${t}</p>`; };
  msg('A procurar…');
  let found;
  try { found = await flyablePlaces(lng, lat); } catch { box.dataset.done = ''; return msg('Não foi possível carregar a lista. Fecha e volta a abrir.'); }
  if (!found.length) return msg('Não encontrei locais num raio de 20 km onde possas levantar voo sem autorização.');
  let kind = '', shown = PLACE_PAGE, list = [];
  const label = (p) => p.name || PLACE_KINDS[p.kind][1];
  const render = () => {
    const all = kind ? found.filter((p) => p.kind === kind) : found;
    list = all.slice(0, shown);
    const chip = (k, text, n) => `<button type="button" class="kind${k === kind ? ' on' : ''}" data-kind="${k}">${text} <small>${n}</small></button>`;
    box.innerHTML = `<div class="kinds">${chip('', 'Tudo', found.length)}${Object.entries(PLACE_KINDS).map(([k, [icon, name]]) => {
      const n = found.filter((p) => p.kind === k).length;
      return n ? chip(k, `${icon} ${name}`, n) : '';
    }).join('')}</div><ul>${list.map((p, i) => `<li><button type="button" class="place" data-i="${i}"><span class="place__pic" title="${PLACE_KINDS[p.kind][1]}">${PLACE_KINDS[p.kind][0]}</span><span class="place__txt"><b>${esc(label(p))}</b><small>${PLACE_KINDS[p.kind][0]} a ${fmtDist(p.dist)}</small></span><span class="place__h place__h--${p.h < 120 ? 'low' : 'ok'}">${p.h} m</span></button>${p.name ? `<a class="place__yt" href="https://www.youtube.com/results?search_query=${encodeURIComponent('drone ' + p.name)}" target="_blank" rel="noopener">Vídeos</a>` : ''}</li>`).join('')}</ul>${all.length > list.length ? '<button type="button" class="more">Ver mais</button>' : ''}<p class="hint">Sem autorização da ANAC necessária, segundo o mapa. No local, confirma que não há pessoas, instalações militares ou proibição de acesso.</p>`;
    const pics = box.querySelectorAll('.place__pic');
    list.forEach((p, i) => placePhoto(p).then((src) => {
      if (src && pics[i].isConnected) pics[i].innerHTML = `<img src="${esc(src)}" alt="" loading="lazy">`;
    }));
  };
  render();
  box.onclick = (e) => {
    const k = e.target.closest('.kind');
    if (k) { kind = k.dataset.kind; shown = PLACE_PAGE; return render(); }
    if (e.target.closest('.more')) { shown += PLACE_PAGE; return render(); }
    const b = e.target.closest('.place'); if (!b) return;
    const p = list[b.dataset.i]; setPoint(p.lon, p.lat, { fly: true });
  };
}

/* ---------- mapa ---------- */
const map = new maplibregl.Map({
  container: 'map',
  center: [-8.0, 39.6], zoom: 6,
  style: {
    version: 8,
    sources: {
      osm: { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], attribution: '© OpenStreetMap' },
      sat: { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], attribution: 'Imagem © Esri' },
    },
    layers: [
      { id: 'osm', type: 'raster', source: 'osm' },
      { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } },
    ],
  },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }));
let marker = null, mapReady = false;
const colorExpr = ['match', ['get', 'type'], 'FREE', '#1f9d55', 'BLOCK', '#d62839', 'OBST', '#d99a00', ...Object.entries(TYPES).flatMap(([k, v]) => [k, v.color]), '#8d99ae'];

function zonesGeoJSON() {
  const feats = [];
  // Com uma altura escolhida: só as zonas onde se pode voar até essa altura sem autorização, a verde.
  const list = altSel
    ? zones.filter((z) => !isNational(z) && activeOn(z, $('#day').value) && altClass(z))
        .map((z) => ({ ...z, type: altClass(z) })).sort((x, y) => ['FREE', 'OBST', 'BLOCK'].indexOf(x.type) - ['FREE', 'OBST', 'BLOCK'].indexOf(y.type))
    : activeZones().map((z) => ({ ...z, type: zoneClass(z) })).sort((a, b) => TYPES[a.type].rank - TYPES[b.type].rank);
  for (const z of list)
    for (const poly of z.polys) feats.push({ type: 'Feature', properties: { type: z.type }, geometry: { type: 'Polygon', coordinates: poly } });
  return { type: 'FeatureCollection', features: feats };
}
function refreshZones() {
  if (!mapReady) return;
  map.getSource('zones').setData(zonesGeoJSON());
  updateLegendCounts();
  if (marker) { const p = marker.getLngLat(); renderResult(p.lng, p.lat); }
}
function applyFilter() {
  const on = [...document.querySelectorAll('#legend input:checked')].map((i) => i.value);
  if (altSel) on.push('FREE', 'OBST', 'BLOCK');
  for (const id of ['zones-fill', 'zones-line']) map.setFilter(id, ['in', ['get', 'type'], ['literal', on]]);
  map.setFilter('zones-stripes', ['all', ['in', ['get', 'type'], ['literal', on]], ['in', ['get', 'type'], ['literal', ['OBSTACLE', 'OBST']]]]);
}
function setPoint(lng, lat, { fly = false } = {}) {
  if (!marker) marker = new maplibregl.Marker({ color: '#0f4c81' });
  marker.setLngLat([lng, lat]).addTo(map);
  if (fly) map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 13) });
  renderResult(lng, lat);
  $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  syncHash();
}
function syncHash() {
  const c = map.getCenter(), p = new URLSearchParams();
  p.set('v', `${map.getZoom().toFixed(1)}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}`);
  if (marker) { const m = marker.getLngLat(); p.set('p', `${m.lat.toFixed(5)},${m.lng.toFixed(5)}`); }
  history.replaceState(null, '', '#' + p.toString());
}
map.on('moveend', syncHash);
map.on('click', (e) => setPoint(e.lngLat.lng, e.lngLat.lat));

/* ---------- legenda e controlos ---------- */
function buildLegend() {
  $('#legend').innerHTML = Object.entries(TYPES).sort((a, b) => b[1].rank - a[1].rank).map(([k, v]) =>
    `<label><input type="checkbox" value="${k}" checked><i style="background:${v.color}55;border-color:${v.color}"></i>${v.label}<small data-count="${k}"></small></label>`).join('');
  $('#legend').addEventListener('change', applyFilter);
}
function updateLegendCounts() {
  const c = {};
  for (const z of activeZones()) c[zoneClass(z)] = (c[zoneClass(z)] || 0) + 1;
  document.querySelectorAll('[data-count]').forEach((el) => { el.textContent = c[el.dataset.count] || 0; });
}
document.querySelectorAll('[data-base]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-base]').forEach((x) => x.classList.toggle('on', x === b));
  for (const id of ['osm', 'sat']) map.setLayoutProperty(id, 'visibility', b.dataset.base === id ? 'visible' : 'none');
  for (const id of ['sat-roads', 'sat-places']) map.setLayoutProperty(id, 'visibility', b.dataset.base === 'sat' ? 'visible' : 'none');
}));
document.querySelectorAll('[data-bounds]').forEach((b) => b.addEventListener('click', () => {
  const [w, s, e, n] = b.dataset.bounds.split(',').map(Number);
  map.fitBounds([[w, s], [e, n]], { padding: 20 });
}));
$('#day').value = new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD na hora local
function buildAltBar() {
  const hs = [...new Set(zones.map(freeHeight).filter((h) => h != null)), 120].sort((a, b) => a - b);
  $('#altchips').innerHTML = [null, ...hs].map((h) => `<button type="button" data-alt="${h ?? ''}" class="${h === altSel ? 'on' : ''}">${h ? h + ' m' : 'Todas'}</button>`).join('');
  document.querySelectorAll('#legend input').forEach((i) => { i.disabled = !!altSel; });
  $('#legend').style.opacity = altSel ? .45 : 1;
  const live = zones.filter((z) => !isNational(z));
  const cnt = (k) => altSel ? live.filter((z) => altClass(z) === k).length : 0, g = cnt('FREE'), o = cnt('OBST'), r = cnt('BLOCK');
  $('#althint').textContent = altSel
    ? `A ${altSel} m — Verde: livre (${g}) · Riscas douradas: só junto a obstáculos (${o}) · Vermelho: precisa de autorização (${r}) · Sem cor: livre.`
    : 'Escolhe uma altura para ver no mapa onde podes (verde) ou não (vermelho) voar sem autorização.';
}
$('#altchips').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  altSel = b.dataset.alt ? Number(b.dataset.alt) : null;
  buildAltBar(); applyFilter(); refreshZones();
});
$('#day').addEventListener('change', () => { if ($('#day').value) refreshZones(); });

/* ---------- pesquisa e localização ---------- */
// Coordenadas coladas do Google Maps: 36°58'54.1"N 7°57'23.0"W, 36.98169, -7.95639 e variantes.
// Devolve null se o texto não for um par de coordenadas (segue então para a pesquisa de moradas).
function parseCoords(text) {
  const s = text.toUpperCase()
    .replace(/[​-‏‪-‮⁦-⁩]/g, '') // marcas invisíveis de copiar/colar
    .replace(/[º˚]/g, '°').replace(/[′’‘´`]/g, "'").replace(/''/g, '"').replace(/[″”“]/g, '"')
    .replace(/−/g, '-').replace(/^[\s(]+|[\s).]+$/g, '');
  const N = '(\\d{1,2}(?:[.,]\\d+)?)';
  const VAL = `(-?\\d{1,3}(?:[.,]\\d+)?)\\s*(?:°\\s*(?:${N}\\s*'\\s*(?:${N}\\s*"\\s*)?)?)?`;
  const H = '([NSEWOL])';
  const value = (d, m, sec) => {
    const num = (x) => (x ? Number(x.replace(',', '.')) : 0);
    if (num(m) >= 60 || num(sec) >= 60) return NaN;
    return (d.startsWith('-') ? -1 : 1) * (Math.abs(num(d)) + num(m) / 60 + num(sec) / 3600);
  };
  let a, b, ha, hb, m;
  if ((m = s.match(new RegExp(`^${VAL}${H}[\\s,;]*${VAL}${H}$`)))) {
    a = value(m[1], m[2], m[3]); ha = m[4]; b = value(m[5], m[6], m[7]); hb = m[8];
  } else if ((m = s.match(new RegExp(`^${H}\\s*${VAL}[\\s,;]*${H}\\s*${VAL}$`)))) {
    ha = m[1]; a = value(m[2], m[3], m[4]); hb = m[5]; b = value(m[6], m[7], m[8]);
  } else if ((m = s.match(new RegExp(`^${VAL}(?:\\s*[,;]\\s*|\\s+)${VAL}$`)))) {
    // sem letras: exige casas decimais ou graus, para não confundir com números de uma morada
    const precise = (d) => /[.,]\d/.test(d);
    if (!(precise(m[1]) || m[2]) || !(precise(m[4]) || m[5])) return null;
    a = value(m[1], m[2], m[3]); b = value(m[4], m[5], m[6]);
  } else return null;
  if (ha) {
    const isLat = (h) => h === 'N' || h === 'S';
    if (isLat(ha) === isLat(hb)) return null;
    const sign = (h) => (h === 'S' || h === 'W' || h === 'O' ? -1 : 1);
    a = sign(ha) * Math.abs(a); b = sign(hb) * Math.abs(b);
    if (!isLat(ha)) [a, b] = [b, a];
  }
  return Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lng: b } : null;
}
// Caixas aproximadas: Continente, Açores, Madeira (com Porto Santo e Selvagens)
const inPortugal = ({ lat, lng }) => [[-10, 36.5, -6.1, 42.2], [-31.4, 36.8, -24.9, 39.8], [-17.4, 29.9, -15.8, 33.2]]
  .some(([w, s, e, n]) => lng >= w && lng <= e && lat >= s && lat <= n);

$('#search').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const q = $('#q').value.trim(), box = $('#suggest');
  if (!q) return;
  const c = parseCoords(q);
  if (c) {
    if (!inPortugal(c)) { box.hidden = false; box.innerHTML = '<li class="hint" style="padding:6px 8px">Essas coordenadas ficam fora de Portugal.</li>'; return; }
    box.hidden = true; $('#q').blur();
    setPoint(c.lng, c.lat, { fly: true });
    return;
  }
  box.hidden = false; box.innerHTML = '<li class="hint" style="padding:6px 8px">A pesquisar…</li>';
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=pt&q=${encodeURIComponent(q)}`, { headers: { 'accept-language': 'pt' } });
    const seen = new Set();
    const res = (await r.json()).filter((x) => !seen.has(x.display_name) && seen.add(x.display_name));
    if (!res.length) { box.innerHTML = '<li class="hint" style="padding:6px 8px">Sem resultados.</li>'; return; }
    box.innerHTML = res.map((x, i) => `<li><button type="button" data-i="${i}">${esc(x.display_name)}</button></li>`).join('');
    box.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const x = res[b.dataset.i]; box.hidden = true;
      setPoint(parseFloat(x.lon), parseFloat(x.lat), { fly: true });
    };
  } catch { box.innerHTML = '<li class="hint" style="padding:6px 8px">Não foi possível pesquisar agora.</li>'; }
});
$('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) return alert('Este browser não suporta geolocalização.');
  navigator.geolocation.getCurrentPosition(
    (p) => setPoint(p.coords.longitude, p.coords.latitude, { fly: true }),
    () => alert('Não foi possível obter a tua localização.'),
    { enableHighAccuracy: true, timeout: 15000 });
});

/* ---------- arranque ---------- */
// Dados: 1) servidor local (node server.js) com dados frescos; 2) alojamento estático (zones.json + meta.json
// gerados pelo workflow). O service worker serve a última cópia se estiveres sem rede.
async function loadData() {
  try {
    const r = await fetch('api/zones');
    if (r.ok && (r.headers.get('content-type') || '').includes('json'))
      return { data: await r.json(), when: r.headers.get('x-data-fetched-at'), src: r.headers.get('x-data-source') };
  } catch { /* sem servidor local: usa os ficheiros estáticos */ }
  const [zr, mr] = await Promise.all([fetch('zones.json'), fetch('meta.json').catch(() => null)]);
  if (!zr.ok) throw new Error('dados indisponíveis');
  const meta = mr && mr.ok ? await mr.json().catch(() => ({})) : {};
  return { data: await zr.json(), when: meta.fetchedAt || null, src: 'static' };
}

buildLegend();
map.on('load', async () => {
  map.addSource('zones', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': colorExpr, 'fill-opacity': 0.28 } });
  const sz = 16, px = new Uint8Array(sz * sz * 4);
  for (let y = 0; y < sz; y++) for (let x = 0; x < sz; x++) if (((x + y) % sz) < 4) { const i = (y * sz + x) * 4; px[i] = 150; px[i + 1] = 100; px[i + 2] = 0; px[i + 3] = 150; }
  map.addImage('stripes', { width: sz, height: sz, data: px });
  map.addLayer({ id: 'zones-stripes', type: 'fill', source: 'zones', paint: { 'fill-pattern': 'stripes' } });
  map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': colorExpr, 'line-width': 1.4 } });
  // Satélite com estradas e nomes de locais por cima das zonas (Esri Reference)
  for (const [id, svc] of [['sat-roads', 'World_Transportation'], ['sat-places', 'World_Boundaries_and_Places']]) {
    map.addSource(id, { type: 'raster', tileSize: 256, maxzoom: 19, tiles: [`https://server.arcgisonline.com/ArcGIS/rest/services/Reference/${svc}/MapServer/tile/{z}/{y}/{x}`] });
    map.addLayer({ id, type: 'raster', source: id, layout: { visibility: 'none' } });
  }
  mapReady = true;
  applyFilter();
  const loading = $('#loading');
  try {
    const { data, when, src } = await loadData();
    zones = data.features.map(buildZone).filter(Boolean);
    $('#dataInfo').textContent = `${zones.length} zonas · dados ANAC de ${when ? new Date(when).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' }) : 'data desconhecida'}${src === 'cache' ? ' (cópia local — ANAC inacessível)' : ''}`;
    const ageDays = when ? (Date.now() - Date.parse(when)) / 864e5 : null;
    if (ageDays === null || ageDays >= 3) {
      const w = $('#stale'); w.hidden = false;
      w.textContent = ageDays === null
        ? 'Não consegui saber a idade destes dados. As zonas temporárias (NOTAM) mudam com frequência — confirma em dnt.anac.pt antes de voar.'
        : `Atenção: estes dados têm ${Math.floor(ageDays)} dias. As zonas temporárias (NOTAM) mudam com frequência — confirma sempre em dnt.anac.pt antes de voar.`;
    }
    loading.hidden = true;
    buildAltBar();
    refreshZones();
    // restaura vista/ponto a partir do link
    const h = new URLSearchParams(initialHash);
    if (h.get('v')) { const [z, la, lo] = h.get('v').split('/').map(Number); if ([z, la, lo].every(isFinite)) map.jumpTo({ center: [lo, la], zoom: z }); }
    if (h.get('p')) { const [la, lo] = h.get('p').split(',').map(Number); if (isFinite(la) && isFinite(lo)) setPoint(lo, la); }
  } catch (err) {
    loading.classList.add('err');
    loading.textContent = 'Não foi possível carregar as zonas: ' + err.message;
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
