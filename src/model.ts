import clipping from 'polygon-clipping';
import proj4 from 'proj4';

export type Point = [number, number];
export type Rings = Point[][];
export interface Building {
  id: string; x: number; z: number; rings: Rings; height: number;
  heightSource: 'tag' | 'levels' | 'estimate' | 'design';
  osm?: string; dataSource?: string; confidence?: number | null; externalId?: string; kind: string; name: string; angle: number; scale: number;
}
export interface Road {
  id: string; points: Point[]; width: number; lanes: number;
  bridge: boolean; layer: number; kind: string; name: string;
}
export interface Stream { id: string; points: Point[]; width: number; kind: string; name: string }
export interface Network { roads: Road[]; streams: Stream[]; water: Rings[] }
export interface Manifest {
  version: number; boundary: Rings[]; bounds: [number, number, number, number];
  center: Point; cell: number; chunk: number; chunks: string[]; size: Point;
  counts: Record<string, number>; places: {name: string; x: number; z: number; kind: string}[];
  area: number; boundaryProperties: {shapeName: string; shapeID: string};
  source: Record<string, string>;
}
export type BrushMode = 'raise' | 'lower' | 'flatten' | 'smooth' | 'canal' | 'pond' | 'levee';
export const zones = {
  residential: ['ที่อยู่อาศัย', '#94c36e'], commercial: ['พาณิชยกรรม', '#61b9dc'],
  industrial: ['อุตสาหกรรม', '#e9b850'], agriculture: ['เกษตรกรรม', '#c6cf62'],
  public: ['บริการสาธารณะ', '#b395e7'], green: ['พื้นที่สีเขียว', '#59bc83'],
  retention: ['พื้นที่รับน้ำ', '#4c9ce8'], protected: ['พื้นที่คุ้มครอง', '#d388af'],
} as const;
export type ZoneKind = keyof typeof zones;
export interface Paint { id: string; point: Point; radius: number; kind: ZoneKind }
export interface Tree { id: string; point: Point }
export interface Project {
  buildings: Record<string, Building | null>;
  roads: Record<string, Road | null>;
  terrain: Record<number, number>;
  zones: Paint[];
  trees: Tree[];
}
export const empty = (): Project => ({buildings: {}, roads: {}, terrain: {}, zones: [], trees: []});
export const uid = () => crypto.randomUUID();
export const keyFor = ([x,z]: Point, size: number) => `${Math.floor(x / size)}_${Math.floor(z / size)}`;
export function insideRing([x,z]: Point, ring: Point[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a,b] = ring[i], [c,d] = ring[j];
    if ((b > z) !== (d > z) && x < (c-a)*(z-b)/(d-b)+a) inside = !inside;
  }
  return inside;
}
export const inside = (point: Point, polygon: Rings) =>
  insideRing(point, polygon[0]) && !polygon.slice(1).some(ring => insideRing(point, ring));
export const inDistrict = (point: Point, manifest: Manifest) => manifest.boundary.some(p => inside(point,p));
export const distance = ([x,z]: Point, [a,b]: Point) => Math.hypot(a-x,b-z);
export function footprint(b: Building): Rings {
  const s = Math.sin(b.angle * Math.PI / 180), c = Math.cos(b.angle * Math.PI / 180);
  return b.rings.map(ring => ring.map(([x,z]) => [b.x+(x*c-z*s)*b.scale,b.z+(x*s+z*c)*b.scale]));
}
export function dimensions(b: Building): Point {
  const xs = b.rings[0].map(p=>p[0]), zs = b.rings[0].map(p=>p[1]);
  return [(Math.max(...xs)-Math.min(...xs))*b.scale,(Math.max(...zs)-Math.min(...zs))*b.scale];
}
export const rectangle = (w: number, d: number): Rings => [[[-w/2,-d/2],[w/2,-d/2],[w/2,d/2],[-w/2,d/2],[-w/2,-d/2]]];
export function newBuilding([x,z]: Point): Building {
  return {id:uid(), x,z, rings:rectangle(14,10),height:7,heightSource:'design',kind:'residential',name:'อาคารใหม่',angle:0,scale:1};
}
export function applyChanges<T extends {id: string}>(base: Iterable<T>, edits: Record<string,T|null>): T[] {
  const entries = new Map(Array.from(base, item => [item.id,item]));
  for (const [id,item] of Object.entries(edits)) {
    if (item) entries.set(id,item);
    else entries.delete(id);
  }
  return [...entries.values()];
}
export function pointOnSegment(p: Point, a: Point, b: Point): Point {
  const dx = b[0]-a[0], dz = b[1]-a[1];
  const t = Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz || 1)));
  return [a[0]+t*dx,a[1]+t*dz];
}
export const lineDistance = (p: Point, points: Point[]) => Math.min(...points.slice(1).map((b,i)=>distance(p,pointOnSegment(p,points[i],b))));
export function snap(p: Point, roads: Road[], tolerance: number): Point {
  let best = p, closest = tolerance;
  for (const road of roads) for (let i=1;i<road.points.length;i++) {
    const a=road.points[i-1], b=road.points[i];
    for (const q of [a,b,pointOnSegment(p,a,b)]) {
      const delta=distance(p,q);
      if(delta<closest){best=q;closest=delta;}
    }
  }
  return best;
}
function intersects(a: Rings, b: Rings) {
  return clipping.intersection(a,b).length > 0;
}
export function buildingWarnings(building: Building, nearby: Building[], network: Network, roads: Road[], map: Manifest) {
  const outline=footprint(building), center: Point=[building.x,building.z];
  const extent=Math.max(...outline[0].map(p=>distance(center,p)));
  const warnings: string[]=[];
  if (clipping.difference(outline,...map.boundary).length) warnings.push('อาคารออกนอกเขตเทศบาล');
  if(nearby.some(other=>other.id!==building.id && distance(center,[other.x,other.z])<extent+Math.hypot(...dimensions(other)) && intersects(outline,footprint(other)))) warnings.push('พื้นที่อาคารซ้อนกัน');
  function hitsLine(item: {points: Point[]; width:number}) {
    if(lineDistance(center,item.points)>extent+item.width/2) return false;
    for(let i=1;i<item.points.length;i++) {
      const [x,z]=item.points[i-1], [a,b]=item.points[i], length=Math.hypot(a-x,b-z);
      if(length===0) continue;
      const dx=(b-z)/length*item.width/2, dz=(x-a)/length*item.width/2;
      const p: Point=[x+dx,z+dz];
      if(intersects(outline,[[p,[a+dx,b+dz],[a-dx,b-dz],[x-dx,z-dz],p]])) return true;
    }
    return false;
  }
  if(roads.some(hitsLine)) warnings.push('อาคารทับแนวถนน');
  if(network.water.some(water=>intersects(outline,water)) || network.streams.some(hitsLine)) warnings.push('อาคารทับแหล่งน้ำ');
  return warnings;
}
export function makeSampler(map: Manifest, base: Float32Array, edits: Project['terrain']) {
  const [x0,z0]=map.bounds, [w,h]=map.size;
  const value=(i:number,j:number)=>edits[j*w+i] ?? base[j*w+i];
  return (x:number,z:number)=>{
    const gx=Math.max(0,Math.min(w-1,(x-x0)/map.cell)), gz=Math.max(0,Math.min(h-1,(z-z0)/map.cell));
    const i=Math.floor(gx), j=Math.floor(gz), u=gx-i, v=gz-j, a=Math.min(w-1,i+1), b=Math.min(h-1,j+1);
    return (1-v)*((1-u)*value(i,j)+u*value(a,j))+v*((1-u)*value(i,b)+u*value(a,b));
  };
}
export function brush(project: Project, map: Manifest, dem: Float32Array, p: Point, radius: number, power: number, mode: BrushMode): Project {
  const [x0,z0]=map.bounds, [w,h]=map.size, cell=map.cell;
  const sample=makeSampler(map,dem,project.terrain), dest=sample(...p);
  const terrain={...project.terrain};
  for(let j=Math.max(0,Math.ceil((p[1]-radius-z0)/cell));j<=Math.min(h-1,Math.floor((p[1]+radius-z0)/cell));j++) {
    for(let i=Math.max(0,Math.ceil((p[0]-radius-x0)/cell));i<=Math.min(w-1,Math.floor((p[0]+radius-x0)/cell));i++) {
      const q: Point=[x0+i*cell,z0+j*cell], t=1-distance(p,q)/radius;
      if(t<=0 || !inDistrict(q,map)) continue;
      const k=j*w+i, current=sample(...q);
      const mean=(sample(q[0]-cell,q[1])+sample(q[0]+cell,q[1])+sample(q[0],q[1]-cell)+sample(q[0],q[1]+cell))/4;
      const sign=mode==='raise'||mode==='levee'?1:-1;
      const factor=Math.min(1,t*power/8);
      const next=mode==='flatten'? current+(dest-current)*factor : mode==='smooth'? current+(mean-current)*factor : current+sign*power*t;
      terrain[k]=Math.round(next*100)/100;
    }
  }
  return {...project,terrain};
}
export const unproject = (map: Manifest,[x,z]:Point): Point => proj4('EPSG:32647','EPSG:4326',[map.center[0]+x,map.center[1]-z]) as Point;
export function roadGraph(roads: Road[]) {
  const nodes: Record<string,Point>={};
  const edges: {from:string;to:string;road:string;lanes:number;width:number}[]=[];
  const add=(p:Point,level:number)=>{
    const k=`${p[0].toFixed(2)},${p[1].toFixed(2)},${level}`;
    nodes[k]=p;
    return k;
  };
  // Split segments where another same-level road has a vertex on their centerline.
  const cells = new Map<string, {point:Point; level:number}[]>();
  const grid=100;
  const index=(point:Point,level:number)=>{
    const key=keyFor(point,grid);
    const cell=cells.get(key)??[];
    cell.push({point,level});
    cells.set(key,cell);
  };
  for(const road of roads) for(const point of road.points) index(point,road.layer);
  const ground=roads.filter(road=>road.layer===0 && !road.bridge);
  for(const road of roads) if(road.bridge && road.layer!==0) {
    for(const p of [road.points[0],road.points[road.points.length-1]]) {
      if(!ground.some(segment=>lineDistance(p,segment.points)<.06)) continue;
      index(p,0);
      edges.push({from:add(p,0),to:add(p,road.layer),road:road.id,lanes:road.lanes,width:road.width});
    }
  }
  for(const road of roads) for(let i=1;i<road.points.length;i++){
    const a=road.points[i-1],b=road.points[i];
    const middle:Point[]=[];
    for(let x=Math.floor((Math.min(a[0],b[0])-.06)/grid); x<=Math.floor((Math.max(a[0],b[0])+.06)/grid);x++)
      for(let z=Math.floor((Math.min(a[1],b[1])-.06)/grid);z<=Math.floor((Math.max(a[1],b[1])+.06)/grid);z++)
        for(const {point,level} of cells.get(`${x}_${z}`)??[])
          if(level===road.layer && distance(a,point)>.06 && distance(b,point)>.06 && distance(point,pointOnSegment(point,a,b))<.06) middle.push(point);
    const ordered=[a,...middle.sort((p,q)=>distance(a,p)-distance(a,q)),b];
    for(let j=1;j<ordered.length;j++) {
      const from=add(ordered[j-1],road.layer),to=add(ordered[j],road.layer);
      if(from!==to) edges.push({from,to,road:road.id,lanes:road.lanes,width:road.width});
    }
  }
  return {nodes,edges};
}
export function geoJSON(map: Manifest, project: Project) {
  const feature=(id:string,type:string,coordinates:unknown,properties:object)=>({type:'Feature',id,geometry:{type,coordinates},properties});
  const transform=(p:Point)=>unproject(map,p);
  const features=[
    ...Object.entries(project.buildings).map(([id,b])=> b ? feature(id,'Polygon',footprint(b).map(r=>r.map(transform)),{layer:'building',height:b.height,heightSource:b.heightSource,kind:b.kind,osm:b.osm,dataSource:b.dataSource,confidence:b.confidence,externalId:b.externalId}) : {type:'Feature',id,geometry:null,properties:{layer:'building',deleted:true}}),
    ...Object.entries(project.roads).map(([id,r])=>r ? feature(id,'LineString',r.points.map(transform),{layer:'road',lanes:r.lanes,width:r.width,bridge:r.bridge,level:r.layer}) : {type:'Feature',id,geometry:null,properties:{layer:'road',deleted:true}}),
    ...project.zones.map(z=>feature(z.id,'Polygon',[circle(z.point,z.radius).map(transform)],{layer:'zone',kind:z.kind})),
    ...project.trees.map(t=>feature(t.id,'Point',transform(t.point),{layer:'vegetation'})),
    ...Object.entries(project.terrain).map(([index,height])=>feature('dem-'+index,'Point',transform([map.bounds[0]+(+index%map.size[0])*map.cell,map.bounds[1]+Math.floor(+index/map.size[0])*map.cell]),{layer:'terrain',height}))
  ];
  return {type:'FeatureCollection',features};
}
export const circle=(p:Point,r:number,count=32):Point[]=>Array.from({length:count+1},(_,i)=>[p[0]+Math.cos(i*2*Math.PI/count)*r,p[1]+Math.sin(i*2*Math.PI/count)*r]);
