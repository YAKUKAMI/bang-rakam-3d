"""Add district-clipped Overture footprints without replacing OSM features."""
import argparse
import json
import math
from pathlib import Path

from shapely import STRtree, make_valid, prepare, transform
from shapely.affinity import translate
from shapely.geometry import Polygon, shape

from import_world import DATA, dump, local, parts, rings

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('geojsonseq', type=Path)
    parser.add_argument('--release', required=True)
    args = parser.parse_args()
    manifest_path = DATA / 'manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    boundary = json.loads((DATA/'district.geojson').read_text(encoding='utf-8'))
    district = make_valid(transform(shape(boundary['geometry']), local, interleaved=False))
    prepare(district)
    chunk_dir = DATA/'chunks'
    chunks = {}
    osm_polygons = []
    for key in manifest['chunks']:
        entries = json.loads((chunk_dir/f'{key}.json').read_text(encoding='utf-8'))
        buildings = [b for b in entries if b.get('osm')]
        if buildings:
            chunks[key] = buildings
        for b in buildings:
            raw = Polygon(b['rings'][0], b['rings'][1:])
            osm_polygons.append(translate(raw, b['x'], b['z']))
    osm_tree = STRtree(osm_polygons)
    seen = set()
    total = 0
    with args.geojsonseq.open(encoding='utf-8-sig') as file:
        for line in file:
            if not line.strip():
                continue
            entry = json.loads(line.lstrip('\x1e'))
            props = entry['properties']
            sources = props.get('sources') or []
            source = next((s for s in sources if not s.get('property')), {})
            dataset = source.get('dataset', 'Overture Maps')
            confidence = source.get('confidence')
            if (entry['id'] in seen or props.get('is_underground') or dataset == 'OpenStreetMap'
                    or confidence is not None and confidence < 0.75):
                continue
            seen.add(entry['id'])
            geom = transform(shape(entry['geometry']), local, interleaved=False)
            if not district.intersects(geom):
                continue
            if not geom.is_valid:
                geom = make_valid(geom)
            clipped = geom if district.covers(geom) else geom.intersection(district)
            for i, poly in enumerate(parts(clipped, 'Polygon')):
                if poly.area < 3:
                    continue
                if any(poly.intersection(osm_polygons[j]).area / min(poly.area,osm_polygons[j].area) > .3
                       for j in osm_tree.query(poly, predicate='intersects')):
                    continue
                center = poly.centroid
                x, z = round(center.x, 2), round(center.y, 2)
                chunks.setdefault(f"{math.floor(x/manifest['chunk'])}_{math.floor(z/manifest['chunk'])}",[]).append({
                    'id': f"ov-{entry['id']}-{i}", 'x': x, 'z': z,
                    'rings': rings(translate(poly, -x, -z)), 'height': 5,
                    'heightSource': 'estimate', 'kind': props.get('subtype') or props.get('class') or 'unknown',
                    'name': (props.get('names') or {}).get('primary') or '', 'angle': 0, 'scale': 1,
                    'dataSource': dataset, 'confidence': confidence, 'externalId': entry['id'],
                })
                total += 1
    if total == 0:
        raise ValueError('No supplemental buildings intersect the district')
    for key, buildings in chunks.items():
        dump(chunk_dir/f'{key}.json', buildings)
    manifest['chunks'] = sorted(chunks)
    manifest['counts']['osmBuildings'] = len(osm_polygons)
    manifest['counts']['overtureBuildings'] = total
    manifest['counts']['buildings'] = total + len(osm_polygons)
    manifest['source']['buildings'] = f'Overture Maps Buildings • {args.release} • ODbL 1.0'
    dump(manifest_path, manifest)
    print(f'Added {total:,} footprints to {len(chunks)} chunks',flush=True)

if __name__ == '__main__':
    main()
