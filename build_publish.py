"""Gera os ficheiros da versão online (publish/zones.json e publish/portugal.json)
a partir de data/zones.json (cópia da ANAC) e do contorno de países Natural Earth.
Uso: python build_publish.py <atlas.json>   (world-atlas countries-10m, topojson)
"""
import json, sys, os

root = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(root, 'publish')
os.makedirs(out, exist_ok=True)

def rnd(c, n=5):
    return [round(c[0], n), round(c[1], n)] if isinstance(c[0], (int, float)) else [rnd(x, n) for x in c]

def pt(a):
    return next((x['text'] for x in a if x['lang'] == 'PT'), a[0]['text'] if a else '')

src = json.load(open(os.path.join(root, 'data', 'zones.json'), encoding='utf-8'))
feats = []
for f in src['features']:
    p, g = f['properties'], f['geometry']
    a = (p.get('zoneAuthority') or [None])[0]
    ext = p.get('extendedProperties') or {}
    layer = g.get('layer') or {}
    rec = {
        'id': p['identifier'], 'name': pt(p['name']), 'type': p['type'], 'reason': p.get('reason', []),
        'message': pt(p.get('message', [])),
        'auth': {'name': pt(a['name']), 'service': pt(a.get('service', [])), 'email': a.get('email'),
                 'phone': a.get('phone'), 'site': a.get('siteURL')} if a else None,
        'notam': ext.get('notam_inf', ''),
        'periods': [[x['startDateTime'], x['endDateTime']] for x in p.get('limitedApplicability', [])],
        'layer': [layer.get('lower'), layer.get('upper'), layer.get('uom'), layer.get('upperReference')],
        'geom': {'t': g['type'], 'c': rnd(g['coordinates']), 'r': (g.get('extent') or {}).get('radius')},
    }
    feats.append(rec)
with open(os.path.join(out, 'zones.json'), 'w', encoding='utf-8') as fh:
    fh.write('{"issued":%s,"zones":[\n' % json.dumps(src['metadata']['issued']))
    fh.write(',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in feats))
    fh.write('\n]}\n')

# --- contorno de Portugal (topojson -> GeoJSON) ---
topo = json.load(open(sys.argv[1], encoding='utf-8'))
sc, tr = topo['transform']['scale'], topo['transform']['translate']
arcs = []
for arc in topo['arcs']:
    x = y = 0; pts = []
    for dx, dy in arc:
        x += dx; y += dy
        pts.append([round(x * sc[0] + tr[0], 3), round(y * sc[1] + tr[1], 3)])
    arcs.append(pts)
def ring(idx):
    r = []
    for i in idx:
        seg = arcs[i] if i >= 0 else arcs[~i][::-1]
        r.extend(seg if not r else seg[1:])
    return r
geom = next(g for g in topo['objects']['countries']['geometries'] if g['properties']['name'] == 'Portugal')
polys = [geom['arcs']] if geom['type'] == 'Polygon' else geom['arcs']
coords = [[ring(r) for r in poly] for poly in polys]
json.dump({'type': 'Feature', 'properties': {}, 'geometry': {'type': 'MultiPolygon', 'coordinates': coords}},
          open(os.path.join(out, 'portugal.json'), 'w'), separators=(',', ':'))
print('zonas:', len(feats), '| tamanhos:', {n: os.path.getsize(os.path.join(out, n)) for n in ('zones.json', 'portugal.json')})
