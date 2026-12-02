"""Prepare a district-aligned RGB mosaic from pinned Sentinel-2 scenes."""
import json
from pathlib import Path

import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject

ROOT = Path(__file__).resolve().parents[1] / 'public' / 'world'
BASE = 'https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com/sentinel-2-c1-l2a/47/Q'
SCENES = [
    ('NU', 'S2B_T47QNU_20250113T035603_L2A'),
    ('PU', 'S2B_T47QPU_20250113T035603_L2A'),
]

def main():
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    ground = np.asarray(Image.open(ROOT / 'ground.webp').convert('RGBA'))
    h, w = ground.shape[:2]
    west, north = manifest['center']
    x0, z0, x1, z1 = manifest['bounds']
    transform = from_bounds(west+x0, north-z1, west+x1, north-z0, w, h)
    mosaic = np.zeros((3,h,w),dtype='uint8')
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_MAX_RETRY=2):
        for tile, name in SCENES:
            rgb = np.zeros_like(mosaic)
            url = f'{BASE}/{tile}/2025/1/{name}/TCI.tif'
            with rasterio.open(url) as src:
                reproject(rasterio.band(src,[1,2,3]),rgb,src_nodata=0,dst_nodata=0,
                    dst_crs='EPSG:32647',dst_transform=transform,resampling=Resampling.bilinear)
            valid = np.any(rgb != 0, axis=0)
            mosaic[:,valid] = rgb[:,valid]
    valid = np.any(mosaic != 0,axis=0)
    included = ground[:,:,3] > 128
    coverage = (valid & included).sum()/included.sum()
    if coverage < 0.985:
        raise ValueError(f'Incomplete Sentinel coverage: {coverage:.2%}')
    print(f'Sentinel coverage inside district: {coverage:.2%}',flush=True)
    # Use the true-color spatial detail with a restrained green planning palette.
    sat = mosaic.transpose(1,2,0).astype('float32')
    tint = ground[:,:,:3].astype('float32')
    sat *= np.array([0.83, 1.02, 0.83],dtype='float32')
    blend = np.where(valid[:,:,None],np.clip(sat*.70+tint*.30,0,255),tint)
    result = np.dstack((blend.astype('uint8'),ground[:,:,3]))
    Image.fromarray(result).save(ROOT/'satellite.webp',quality=86,method=4)
    manifest['source']['imagery'] = 'Contains modified Copernicus Sentinel-2 data 2025 • 2025-01-13'
    manifest['imageryScenes'] = [name for _,name in SCENES]
    (ROOT/'manifest.json').write_text(json.dumps(manifest,separators=(',',':'),ensure_ascii=False),encoding='utf-8')

if __name__ == '__main__':
    main()
