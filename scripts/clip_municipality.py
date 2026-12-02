"""Clip a built district world to the NSO Bang Rakam municipal survey polygon."""
import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from shapely import make_valid, transform
from shapely.geometry import LineString, Point, Polygon, shape
from shapely.affinity import translate

from import_world import dump, local, parts, rings, coordinates

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("district", type=Path)
    parser.add_argument("boundary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source, dest = args.district, args.output
    if source.resolve() == dest.resolve():
        raise ValueError("Choose a separate output directory")
    def read(path):
        return json.loads(path.read_text(encoding="utf-8-sig"))
    m = read(source/"manifest.json")
    reference = read(args.boundary)
    candidates = reference["features"] if reference["type"] == "FeatureCollection" else [reference]
    feature, = [f for f in candidates if f["properties"].get("muni_code") == "651995"]
    polygon = make_valid(transform(shape(feature["geometry"]), local, interleaved=False))
    if not 1e6 < polygon.area < 4e6:
        raise ValueError("Unexpected municipality geometry")
    net = read(source/"network.json")
    (dest/"chunks").mkdir(parents=True, exist_ok=True)
    x0,z0,x1,z1=m["bounds"]
    step=m["cell"]
    a,b,c,d=[int((math.floor(v/step) if i<2 else math.ceil(v/step))*step) for i,v in enumerate(polygon.bounds)]
    i,j,k,l=(a-x0)//step,(b-z0)//step,(c-x0)//step,(d-z0)//step
    w,h=m["size"]
    dem=np.fromfile(source/"elevation.f32",dtype="<f4").reshape(h,w)
    dem[j:l+1,i:k+1].tofile(dest/"elevation.f32")
    for filename in ("ground.webp","satellite.webp"):
        image=Image.open(source/filename).convert("RGBA")
        sx,sy=image.width/(x1-x0),image.height/(z1-z0)
        crop=image.crop(tuple(round(v) for v in ((a-x0)*sx,(b-z0)*sy,(c-x0)*sx,(d-z0)*sy)))
        mask=Image.new("L",crop.size)
        draw=ImageDraw.Draw(mask)
        def pixels(seq):
            return [((x-a)*crop.width/(c-a),(z-b)*crop.height/(d-b)) for x,z in seq]
        for poly in parts(polygon,"Polygon"):
            draw.polygon(pixels(poly.exterior.coords),fill=255)
            for hole in poly.interiors:
                draw.polygon(pixels(hole.coords),fill=0)
        crop.putalpha(mask)
        crop.save(dest/filename,quality=92)
    for layer in ("roads","streams"):
        cut=[]
        for item in net[layer]:
            line=LineString(item["points"])
            for index,segment in enumerate(parts(line.intersection(polygon),"LineString")):
                if segment.length>.1:
                    cut.append(dict(item,id=item["id"] if index==0 else item["id"]+"-m"+str(index),points=coordinates(segment.coords)))
        net[layer]=cut
    net["water"]=[rings(p) for rr in net["water"] for p in parts(make_valid(Polygon(rr[0],rr[1:])).intersection(polygon),"Polygon")]
    chunks={}
    buildings=[]
    for key in m["chunks"]:
        for item in read(source/"chunks"/(key+".json")):
            x,z=item["x"],item["z"]
            rr=item["rings"]
            raw=translate(make_valid(Polygon(rr[0],rr[1:])),x,z)
            for index,poly in enumerate(parts(raw.intersection(polygon),"Polygon")):
                if poly.area<.25:
                    continue
                p=poly.centroid
                x,z=round(p.x,2),round(p.y,2)
                new=dict(item,x=x,z=z,rings=rings(translate(poly,-x,-z)),id=item["id"] if index==0 else item["id"]+"-m"+str(index))
                buildings.append(new)
                key2=f"{math.floor(x/m['chunk'])}_{math.floor(z/m['chunk'])}"
                chunks.setdefault(key2,[]).append(new)
    for key,items in chunks.items():
        dump(dest/"chunks"/(key+".json"),items)
    osm=sum("osm" in b for b in buildings)
    m.update(bounds=[a,b,c,d],size=[k-i+1,l-j+1],boundary=[rings(p) for p in parts(polygon,"Polygon")],
        chunks=sorted(chunks),area=round(polygon.area/1e6,2),boundaryProperties={"shapeName":"Bang Rakam Municipality","shapeID":"651995"},
        counts=dict(buildings=len(buildings),osmBuildings=osm,overtureBuildings=len(buildings)-osm,roads=len(net["roads"]),streams=len(net["streams"])),
        places=[p for p in m["places"] if polygon.covers(Point(p["x"],p["z"]))])
    m["source"]["boundary"]="National Statistical Office of Thailand municipal survey boundary, 651995"
    dump(dest/"municipality.geojson",feature)
    dump(dest/"network.json",net)
    dump(dest/"manifest.json",m)
    print(m["area"],m["bounds"],m["counts"],m["places"])

if __name__ == "__main__":
    main()
