"""Build a local, district-clipped world from source data."""
import argparse
import concurrent.futures
import io
import json
import math
from pathlib import Path

import numpy as np
import osmium
import requests
from PIL import Image, ImageDraw
from pyproj import Transformer
from shapely import from_wkb, make_valid
from shapely.geometry import LineString, shape, mapping
from shapely.ops import transform

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'public' / 'world'
BOUNDARY_API = 'https://www.geoboundaries.org/api/current/gbOpen/THA/ADM2/'
TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium'
CENTER = (619000, 1851000)
CELL = 32
CHUNK = 1600
ZOOM = 12
FORWARD = Transformer.from_crs(4326, 32647, always_xy=True).transform
REVERSE = Transformer.from_crs(32647, 4326, always_xy=True).transform

def get(url):
    response = requests.get(url, timeout=120)
    response.raise_for_status()
    return response

def boundary(file):
    if file.exists():
        return json.loads(file.read_text(encoding='utf-8-sig'))
    metadata = get(BOUNDARY_API).json()
    features = get(metadata['gjDownloadURL']).json()['features']
    matches = [feature for feature in features if 'rakam' in feature['properties']['shapeName'].lower()]
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one Bang Rakam ADM2, got {len(matches)}')
    file.write_text(json.dumps(matches[0]), encoding='utf-8')
    return matches[0]

def local(x, y):
    easting, northing = FORWARD(x, y)
    return np.asarray(easting) - CENTER[0], CENTER[1] - np.asarray(northing)

def parts(geometry, kind):
    if geometry.is_empty:
        return
    if geometry.geom_type == kind:
        yield geometry
    elif hasattr(geometry, 'geoms'):
        for part in geometry.geoms:
            yield from parts(part, kind)

def coordinates(points):
    return [[round(x, 2), round(z, 2)] for x, z in points]

def rings(poly):
    return [coordinates(poly.exterior.coords), *[coordinates(r.coords) for r in poly.interiors]]

def number(value):
    try:
        n = float(value.strip().removesuffix(' m'))
        return n if math.isfinite(n) and n > 0 else None
    except (ValueError, AttributeError):
        return None

def classification(tags):
    if tags.get('natural') == 'water' or tags.get('landuse') in ('reservoir', 'basin') or tags.get('waterway') == 'riverbank':
        return 'water'
    if tags.get('landuse') in ('farmland', 'farmyard', 'orchard', 'meadow', 'plant_nursery', 'grass'):
        return 'farm'
    if tags.get('landuse') in ('forest',) or tags.get('natural') in ('wood', 'scrub'):
        return 'wood'
    if tags.get('landuse') in ('residential', 'commercial', 'industrial', 'retail'):
        return 'settlement'

def collect(pbf, district):
    factory = osmium.geom.WKBFactory()
    layers = {name: [] for name in ['buildings', 'roads', 'streams', 'land', 'places']}
    lon0, lat0, lon1, lat1 = transform(lambda x, z: REVERSE(np.asarray(x) + CENTER[0], CENTER[1] - np.asarray(z)), district).bounds

    class Reader(osmium.SimpleHandler):
        def way(self, way):
            tags = way.tags
            road, stream = tags.get('highway'), tags.get('waterway')
            if not road and stream not in ('river', 'canal', 'stream', 'ditch', 'drain'):
                return
            try:
                coords = [(node.lon, node.lat) for node in way.nodes]
            except osmium.InvalidLocationError:
                return
            if len(coords) < 2:
                return
            xs, ys = zip(*coords)
            if max(xs) < lon0 or min(xs) > lon1 or max(ys) < lat0 or min(ys) > lat1:
                return
            line = LineString(coords)
            if road:
                kind = 'roads'
                lanes = number(tags.get('lanes')) or (2 if road in ('trunk', 'primary', 'secondary', 'tertiary', 'residential') else 1)
                width = number(tags.get('width')) or lanes * (3.3 if lanes > 1 else 3)
                prop = dict(kind=road, lanes=int(lanes), width=width, bridge=tags.get('bridge', 'no') != 'no', layer=int(tags.get('layer', '0')) if tags.get('layer', '0').lstrip('-').isdigit() else 0)
            else:
                kind = 'streams'
                width = number(tags.get('width')) or {'river': 30, 'canal': 8, 'stream': 4, 'ditch': 2, 'drain': 3}[stream]
                prop = dict(kind=stream, width=width)
            for i, part in enumerate(parts(transform(local, line).intersection(district), 'LineString')):
                layers[kind].append(dict(id=f'w{way.id}-{i}', points=coordinates(part.coords), name=tags.get('name:th', tags.get('name', '')), **prop))

        def area(self, area):
            tags = area.tags
            building = tags.get('building')
            kind = classification(tags)
            if not building and not kind:
                return
            try:
                geom = from_wkb(bytes.fromhex(factory.create_multipolygon(area)))
            except (RuntimeError, ValueError):
                return
            x0, y0, x1, y1 = geom.bounds
            if x1 < lon0 or x0 > lon1 or y1 < lat0 or y0 > lat1:
                return
            raw = transform(local, geom)
            if not raw.is_valid:
                raw = make_valid(raw)
            clipped = raw.intersection(district)
            for i, poly in enumerate(parts(clipped, 'Polygon')):
                if poly.area < 0.25:
                    continue
                if building:
                    h = number(tags.get('height'))
                    levels = number(tags.get('building:levels'))
                    center = poly.centroid
                    x, z = round(center.x, 2), round(center.y, 2)
                    footprint = transform(lambda a, b: (np.asarray(a) - x, np.asarray(b) - z), poly)
                    layers['buildings'].append(dict(id=f'b{area.id}-{i}', osm=f"{'way' if area.from_way() else 'relation'}/{area.orig_id()}", x=x, z=z,
                        rings=rings(footprint), height=h or (levels * 3.2 if levels else 5), heightSource='tag' if h else 'levels' if levels else 'estimate',
                        kind=building, name=tags.get('name:th', tags.get('name', '')), angle=0, scale=1))
                elif kind:
                    layers['land'].append(dict(kind=kind, rings=rings(poly.simplify(0.4, preserve_topology=True))))

        def node(self, node):
            if node.tags.get('place') not in ('town', 'village', 'hamlet', 'suburb') or not node.location.valid():
                return
            name = node.tags.get('name:th', node.tags.get('name'))
            if name and lon0 <= node.lon <= lon1 and lat0 <= node.lat <= lat1:
                from shapely.geometry import Point
                x, z = local(node.lon, node.lat)
                if district.covers(Point(x, z)):
                    layers['places'].append(dict(name=name, x=round(float(x), 1), z=round(float(z), 1), kind=node.tags.get('place')))

    Reader().apply_file(str(pbf), locations=True, idx='flex_mem')
    return layers

def elevation(bounds):
    x0, z0, x1, z1 = bounds
    xs = np.arange(x0, x1 + CELL, CELL)
    zs = np.arange(z0, z1 + CELL, CELL)
    east, south = np.meshgrid(xs, zs)
    lon, lat = REVERSE(east + CENTER[0], CENTER[1] - south)
    world = 256 * 2**ZOOM
    px = ((lon + 180) / 360 * world).astype(int)
    py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * world).astype(int)
    tx, ty = px // 256, py // 256
    keys = sorted(set(zip(tx.ravel(), ty.ravel())))
    def tile(key):
        x, y = key
        data = get(f'{TERRAIN}/{ZOOM}/{x}/{y}.png').content
        pixels = np.asarray(Image.open(io.BytesIO(data)).convert('RGB'), dtype=np.float32)
        return key, pixels[:, :, 0] * 256 + pixels[:, :, 1] + pixels[:, :, 2] / 256 - 32768
    dem = np.zeros(east.shape, dtype='<f4')
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for (x, y), height in pool.map(tile, keys):
            mask = (tx == x) & (ty == y)
            dem[mask] = height[py[mask] % 256, px[mask] % 256]
    return dem

def imagery(bounds, district, land, streams, roads):
    x0, z0, x1, z1 = bounds
    detail = 8
    w, h = (x1 - x0) // detail, (z1 - z0) // detail
    def pixels(points):
        return [((x - x0) / detail, (z - z0) / detail) for x, z in points]

    classes = Image.new('L', (w, h))
    draw = ImageDraw.Draw(classes)
    colors = {'farm': 1, 'wood': 2, 'settlement': 3, 'water': 4}
    for cover in sorted(land, key=lambda item: colors[item['kind']]):
        draw.polygon(pixels(cover['rings'][0]), fill=colors[cover['kind']])
        for hole in cover['rings'][1:]:
            draw.polygon(pixels(hole), fill=0)
    for line in streams:
        draw.line(pixels(line['points']), fill=4, width=max(1, round(line['width'] / detail)))
    # Overview cartography is baked into the texture. Detailed ribbons are drawn by the editor.
    for road in roads:
        if road['kind'] in ('trunk', 'primary', 'secondary', 'tertiary'):
            draw.line(pixels(road['points']), fill=5, width=1)
    mask = Image.new('L', (w, h))
    draw = ImageDraw.Draw(mask)
    for part in parts(district, 'Polygon'):
        draw.polygon(pixels(part.exterior.coords), fill=255)
        for hole in part.interiors:
            draw.polygon(pixels(hole.coords), fill=0)
    palette = np.array([[108,135,83],[132,151,87],[60,100,65],[145,142,106],[47,119,141],[175,164,130]], dtype=np.int16)
    array = np.array(classes)
    rgb = palette[array]
    rng = np.random.default_rng(1307)
    coarse = Image.fromarray(rng.integers(0, 255, (h//40+1, w//40+1), dtype='uint8')).resize((w,h), Image.Resampling.BICUBIC)
    noise = (np.asarray(coarse, dtype=np.int16) - 128) // 9 + rng.integers(-5, 6, (h,w), dtype=np.int16)
    rgb += noise[..., None]
    # Subtle field texture is illustrative and applied only to mapped farmland.
    row = (np.arange(h)[:, None] + np.arange(w)[None, :] // 8) % 5 == 0
    rgb[(array == 1) & row] -= 9
    img = Image.fromarray(np.dstack((np.clip(rgb, 0, 255).astype('uint8'), np.asarray(mask))))
    img.save(DATA / 'ground.webp', quality=87, method=4)

def dump(path, data):
    path.write_text(json.dumps(data, separators=(',', ':'), ensure_ascii=False, allow_nan=False), encoding='utf-8')

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pbf', required=True, type=Path)
    parser.add_argument('--boundary', type=Path, default=ROOT / 'boundary.geojson')
    args = parser.parse_args()
    feature = boundary(args.boundary)
    properties = feature['properties']
    if properties.get('shapeName','').casefold() != 'bang rakam' or properties.get('shapeType') != 'ADM2':
        raise ValueError('The boundary must identify Bang Rakam as an ADM2 district')
    district = make_valid(transform(local, shape(feature['geometry'])))
    reader = osmium.io.Reader(str(args.pbf))
    osm_snapshot = reader.header().get('osmosis_replication_timestamp')
    reader.close()
    if not 700e6 < district.area < 1200e6:
        raise ValueError(f'Unexpected Bang Rakam district area: {district.area / 1e6:.1f} km²')
    bounds = [int((math.floor(v / CELL) if i < 2 else math.ceil(v / CELL)) * CELL) for i, v in enumerate(district.bounds)]
    print('District verified:', feature['properties'], bounds, round(district.area / 1e6, 2), flush=True)
    (DATA / 'chunks').mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        dem_task = pool.submit(elevation, bounds)
        layers = collect(args.pbf, district)
        dem = dem_task.result()
    counts = {k: len(v) for k,v in layers.items()}
    if not counts['buildings'] or not counts['roads']:
        raise ValueError(f'OSM extraction incomplete: {counts}')
    print('Extracted:', counts, 'DEM', dem.shape, float(dem.min()), float(dem.max()), flush=True)
    imagery(bounds, district, layers['land'], layers['streams'], layers['roads'])
    dem.tofile(DATA / 'elevation.f32')
    chunks = {}
    for building in layers['buildings']:
        key = f"{math.floor(building['x'] / CHUNK)}_{math.floor(building['z'] / CHUNK)}"
        chunks.setdefault(key, []).append(building)
    for key, buildings in chunks.items():
        dump(DATA / 'chunks' / f'{key}.json', buildings)
    dump(DATA / 'network.json', {k: layers[k] for k in ['roads','streams'] } | {'water': [item['rings'] for item in layers['land'] if item['kind'] == 'water']})
    dump(DATA / 'manifest.json', dict(version=1, boundary=[rings(p) for p in parts(district.simplify(1, preserve_topology=True), 'Polygon')],
        bounds=bounds, center=CENTER, cell=CELL, chunk=CHUNK, chunks=sorted(chunks), size=[dem.shape[1], dem.shape[0]],
        counts=counts, osmSnapshot=osm_snapshot, places=layers['places'], area=round(district.area/1e6,1), boundaryProperties=feature['properties'],
        source=dict(boundary='geoBoundaries THA ADM2 • RTSD / OCHA ROAP • 2019', osm='OpenStreetMap contributors / Geofabrik', elevation='Mapzen Terrain Tiles / Tilezen')))
    dump(DATA / 'district.geojson', feature)

if __name__ == '__main__':
    main()
