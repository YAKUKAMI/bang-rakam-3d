import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {applyChanges,circle,distance,footprint,inDistrict,inside,keyFor,lineDistance,makeSampler,type Building,type Manifest,type Network,type Point,type Project,type Road,type Rings} from './model';

export const worldURL = import.meta.env.BASE_URL + 'municipality/';
export const townDistance=1640;
export type View = '3d'|'2d'|'street';
interface WorldEvents {
  move: (p:Point|null,y:number) => void;
  action: (p:Point, building?:Building, road?:Road, multi?:boolean) => void;
  drag: (p:Point,dx:number,dz:number,done:boolean) => void;
  camera: (p:Point,zoom:number,bearing:number) => void;
  ready: (world: World) => void;
  error: (message:string) => void;
}
async function load(url:string, signal:AbortSignal) {
  const res=await fetch(worldURL+url,{signal});
  if(!res.ok) throw new Error(url+' • HTTP '+res.status);
  return res;
}
async function texture(signal:AbortSignal, filename: string) {
  const blob=await (await load(filename,signal)).blob();
  const bitmap=await createImageBitmap(blob,{imageOrientation:'flipY'});
  const tex=new T.Texture(bitmap);
  tex.colorSpace=T.SRGBColorSpace;
  tex.anisotropy=8;
  tex.needsUpdate=true;
  return tex;
}
const dispose = (group:T.Group) => {
  for(const object of [...group.children]) {
    object.traverse(child=>{
      if(child instanceof T.Mesh||child instanceof T.Line) child.geometry.dispose();
    });
    group.remove(object);
  }
};
const roadColors: Record<string,number>={trunk:0x948779,primary:0xa89e8b,secondary:0x8f8877,tertiary:0x8a836e,residential:0x9b947e,track:0xafa57d};
const rooftops=[0xd5bba0,0xc1b3a3,0xa87152,0x7b8a89,0xaaa69c,0x8b7770];
const wall = new T.MeshStandardMaterial({vertexColors:true,roughness:0.92});
const selectedMaterial = new T.MeshStandardMaterial({color:0xd8c497,emissive:0x9f7b37,emissiveIntensity:0.18});
const selectedEdge = new T.LineBasicMaterial({color:0xffdf95});
const lineMaterial=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2});
const treeMaterial=new T.MeshStandardMaterial({color:0x3a6b42,roughness:1});
const zoneMaterials=new Map<string,T.MeshBasicMaterial>();
const cursorMaterial=new T.LineBasicMaterial({color:0xffcf79,depthTest:false,transparent:true,opacity:.88});

function shapeOf(rings:Rings) {
  const points = (ring:Point[])=>ring.map(([x,z])=>new T.Vector2(x,-z));
  const shape=new T.Shape(points(rings[0]));
  shape.holes=rings.slice(1).map(r=>new T.Path(points(r)));
  return shape;
}
function buildingGeometry(b: Building, elevation:number) {
  const shape = shapeOf(b.rings);
  const geometry = new T.ExtrudeGeometry(shape,{depth:b.height, bevelEnabled:false,curveSegments:1});
  geometry.scale(b.scale,b.scale,1);
  geometry.rotateX(-Math.PI/2);
  geometry.rotateY(-b.angle*Math.PI/180);
  geometry.translate(b.x,elevation,b.z);
  const roof=new T.Color(rooftops[Math.abs(Math.round(b.x*7+b.z*13))%rooftops.length]);
  const side=new T.Color(0xd8c7ac);
  const normals=geometry.getAttribute('normal');
  const colors=new Float32Array(normals.count*3);
  for(let i=0;i<normals.count;i++) (normals.getY(i)>.6?roof:side).toArray(colors,i*3);
  geometry.setAttribute('color',new T.BufferAttribute(colors,3));
  return geometry;
}

function pushRibbon(vertices:number[], colors:number[], road: {points:Point[];width:number}, color:T.Color, y:(x:number,z:number)=>number) {
  for(let i=1;i<road.points.length;i++){
    const a=road.points[i-1],b=road.points[i];
    const length=distance(a,b);
    if(length<.01) continue;
    const steps=Math.ceil(length/24);
    const dx=(b[1]-a[1])/length*road.width/2, dz=(a[0]-b[0])/length*road.width/2;
    const pair=(t:number):[T.Vector3,T.Vector3]=>{
      const x=T.MathUtils.lerp(a[0],b[0],t),z=T.MathUtils.lerp(a[1],b[1],t);
      return [new T.Vector3(x+dx,y(x+dx,z+dz),z+dz), new T.Vector3(x-dx,y(x-dx,z-dz),z-dz)];
    };
    let [left,right]=pair(0);
    for(let j=1;j<=steps;j++){
      const [l,r]=pair(j/steps);
      for(const v of [left,right,l,l,right,r]){
        vertices.push(v.x,v.y,v.z); colors.push(color.r,color.g,color.b);
      }
      left=l;right=r;
    }
  }
}

export class World {
  static async create(host:HTMLDivElement, events:WorldEvents, signal:AbortSignal) {
    const [map,dem,network]=await Promise.all([
      load('manifest.json',signal).then(r=>r.json() as Promise<Manifest>),
      load('elevation.f32',signal).then(r=>r.arrayBuffer()).then(b=>new Float32Array(b)),
      load('network.json',signal).then(r=>r.json() as Promise<Network>),
    ]);
    const tex=await texture(signal,map.source.imagery?'satellite.webp':'ground.webp');
    if(map.size[0]*map.size[1]!==dem.length || !map.boundary.length) throw new Error('ข้อมูลขอบเขตหรือความสูงไม่สมบูรณ์');
    if(signal.aborted) {tex.dispose(); (tex.image as ImageBitmap).close(); return;}
    const world=new World(host,events,signal,map,dem,network,tex);
    events.ready(world);
  }

  readonly renderer:T.WebGLRenderer;
  readonly scene=new T.Scene();
  readonly camera=new T.PerspectiveCamera(49,1,.8,160000);
  readonly controls:OrbitControls;
  readonly terrain=new T.Group();
  readonly buildings=new T.Group();
  readonly networkLayer=new T.Group();
  readonly overlays=new T.Group();
  readonly border=new T.Group();
  readonly chunks=new Map<string,Building[]>();
  readonly pending=new Set<string>();
  readonly failed=new Set<string>();
  readonly labels: {point:Point; element:HTMLDivElement; major:boolean}[]=[];
  readonly observer:ResizeObserver;
  readonly keys=new Set<string>();
  readonly ray=new T.Raycaster();
  readonly sun=new T.DirectionalLight(0xffedca,2.0);
  readonly groundMaterial:T.MeshStandardMaterial;
  readonly contourUniform={value:0};
  readonly cursor=new T.Group();
  sample: (x:number,z:number)=>number;
  project: Project={buildings:{},roads:{},terrain:{},zones:[],trees:[]};
  selected=new Set<string>();
  view:View='3d';
  tool='select';
  radius=100;
  visibility={boundary:true, buildings:true, roads:true, water:true, vegetation:true};
  zoneVisibility=new Set<string>();
  zoneColors: Record<string,string>={};
  preview:Point[]=[];
  hover:Point|null=null;
  private lastPart='';
  private activeKeys=new Set<string>();
  private origin: {x:number;y:number;point:Point;building?:Building;road?:Road;multi:boolean;drag:boolean}|null=null;
  private moving=false;
  private frame=0;
  private dirty=true;
  private reportCamera=true;
  private buildingDirty=false;
  private frameCount=0;
  private start=performance.now();
  private streamError='';
  private worldSize:number;

  private constructor(readonly host:HTMLDivElement, readonly events:WorldEvents, readonly signal:AbortSignal,
      readonly map:Manifest,readonly dem:Float32Array,readonly network:Network,readonly tex:T.Texture) {
    this.sample=makeSampler(map,dem,{});
    const [x0,z0,x1,z1]=map.bounds;
    this.worldSize=Math.max(x1-x0,z1-z0);
    this.renderer=new T.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.65));
    this.renderer.setClearColor(0x8fb3aa);
    this.renderer.outputColorSpace=T.SRGBColorSpace;
    this.renderer.toneMapping=T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure=1.18;
    this.renderer.shadowMap.enabled=true;
    this.renderer.shadowMap.type=T.PCFShadowMap;
    const canvas=this.renderer.domElement;
    canvas.tabIndex=0;
    canvas.setAttribute('aria-label','โลกสามมิติ เทศบาลตำบลบางระกำ');
    host.prepend(canvas);
    this.scene.fog=new T.FogExp2(0xaac8bd,.000018);
    this.scene.add(new T.HemisphereLight(0xeaf6eb,0x576846,2.0),this.sun,this.sun.target,this.terrain,this.networkLayer,this.buildings,this.border,this.overlays,this.cursor);
    this.sun.shadow.mapSize.set(1024,1024);
    this.sun.shadow.bias=-.00025;
    this.sun.shadow.normalBias=.75;
    this.sun.shadow.camera.near=10;
    this.sun.shadow.camera.far=9000;
    this.sun.shadow.camera.left=-1200;
    this.sun.shadow.camera.right=1200;
    this.sun.shadow.camera.bottom=-1200;
    this.sun.shadow.camera.top=1200;
    this.groundMaterial=new T.MeshStandardMaterial({map:tex,alphaTest:.44,roughness:1});
    this.groundMaterial.onBeforeCompile=shader=>{
      shader.uniforms.contours=this.contourUniform;
      shader.vertexShader='varying float terrainHeight;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nterrainHeight = position.y;');
      shader.fragmentShader='varying float terrainHeight;\nuniform float contours;\n'+shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\nfloat band = abs(fract(terrainHeight / 5.0 + 0.5) - 0.5);\nfloat edge = max(fwidth(terrainHeight / 5.0), 0.017);\ndiffuseColor.rgb *= 1.0 - contours * (1.0 - smoothstep(0.0, edge, band)) * 0.43;');
    };
    this.controls=new OrbitControls(this.camera,canvas);
    this.controls.enableDamping=true;
    this.controls.dampingFactor=.13;
    this.controls.minDistance=18;
    this.controls.maxDistance=this.worldSize*2.9;
    this.controls.maxPolarAngle=Math.PI/2-.015;
    this.controls.zoomSpeed=1.25;
    this.controls.mouseButtons={LEFT:null,MIDDLE:T.MOUSE.PAN,RIGHT:T.MOUSE.ROTATE};
    this.controls.touches={ONE:T.TOUCH.ROTATE,TWO:T.TOUCH.DOLLY_PAN};
    this.controls.screenSpacePanning=false;
    this.makeTerrain();
    this.makeBorder();
    const places=map.places.filter(p=>p.name.includes('บางระกำ')||p.kind==='town'||p.kind==='village');
    for(const place of places) {
      const element=document.createElement('div');
      const major=place.name.includes('บางระกำ');
      element.className='world-label'+(major?' major':'');
      element.textContent=place.name;
      host.appendChild(element);
      this.labels.push({point:[place.x,place.z],element,major});
    }
    this.observer=new ResizeObserver(()=>{
      if(host.clientWidth===0 || host.clientHeight===0) return;
      this.camera.aspect=host.clientWidth/host.clientHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(host.clientWidth,host.clientHeight);
      this.dirty=true;
    });
    this.observer.observe(host);
    this.attach();
    this.town();
    this.animate();
  }

  town() {
    const p=this.map.places.find(p=>p.name.includes('บางระกำ') && p.kind==='town')
      ?? this.map.places.find(p=>p.name.includes('บางระกำ'));
    if(p) this.look([p.x,p.z],townDistance,.94,.27);
    else this.look([-5800,2800],townDistance,.94,.27);
  }
  overview() {
    const [x0,z0,x1,z1]=this.map.bounds;
    const aspect=this.host.clientWidth/Math.max(1,this.host.clientHeight);
    const depth=Math.max(z1-z0,(x1-x0)/Math.max(.25,aspect));
    const fit=depth/(2*Math.tan(T.MathUtils.degToRad(this.camera.fov/2)));
    this.look([(x0+x1)/2,(z0+z1)/2+Math.min(1600,depth*.035)],fit*1.38,.08,0);
  }
  look(p:Point, length=this.camera.position.distanceTo(this.controls.target),angle=this.controls.getPolarAngle(),azimuth=this.controls.getAzimuthalAngle()){
    const polar=this.view==='2d'?.005:this.view==='street'?1.54:angle;
    this.controls.target.set(p[0],this.sample(...p),p[1]);
    this.camera.position.copy(this.controls.target).add(new T.Vector3().setFromSpherical(new T.Spherical(length,polar,azimuth)));
    this.controls.update();
    this.reportCamera=true;
    this.dirty=true;
    this.stream();
  }
  zoom(factor:number) {
    const target=this.controls.target;
    this.look([target.x,target.z],T.MathUtils.clamp(this.camera.position.distanceTo(target)*factor,18,this.controls.maxDistance));
  }
  setView(view:View) {
    this.view=view;
    this.controls.minPolarAngle=view==='2d'?.005:0;
    this.controls.maxPolarAngle=view==='2d'?.005:Math.PI/2-.005;
    this.controls.enableRotate=view!=='2d';
    const {x,z}=this.controls.target;
    const length=this.camera.position.distanceTo(this.controls.target);
    this.look([x,z],view==='street'?75:length,view==='3d'?.86:.005,view==='2d'?0:this.controls.getAzimuthalAngle());
  }
  private makeTerrain() {
    const [x0,z0,x1,z1]=this.map.bounds;
    const [w,h]=this.map.size, cell=this.map.cell;
    const size=48;
    for(let z=0;z<h-1;z+=size) for(let x=0;x<w-1;x+=size) {
      const nx=Math.min(size,w-1-x),nz=Math.min(size,h-1-z);
      const geometry=new T.PlaneGeometry(nx*cell,nz*cell,nx,nz);
      geometry.rotateX(-Math.PI/2);
      geometry.translate(x0+(x+nx/2)*cell,0,z0+(z+nz/2)*cell);
      const pos=geometry.getAttribute('position'),uv=geometry.getAttribute('uv');
      for(let i=0;i<pos.count;i++) uv.setXY(i,(pos.getX(i)-x0)/(x1-x0),1-(pos.getZ(i)-z0)/(z1-z0));
      const mesh=new T.Mesh(geometry,this.groundMaterial);
      mesh.receiveShadow=true;
      mesh.userData.extent=[x0+x*cell,z0+z*cell,x0+(x+nx)*cell,z0+(z+nz)*cell];
      this.terrain.add(mesh);
    }
    this.updateTerrain();
  }
  private updateTerrain(changed?:Set<number>) {
    const [x0,z0]=this.map.bounds, w=this.map.size[0];
    const cell=this.map.cell;
    const points=changed && [...changed].map(i=>[x0+i%w*cell,z0+Math.floor(i/w)*cell]);
    for(const mesh of this.terrain.children as T.Mesh[]) {
      const [a,b,c,d]=mesh.userData.extent as number[];
      if(points && !points.some(([x,z])=>x>=a&&x<=c&&z>=b&&z<=d)) continue;
      const attribute=mesh.geometry.getAttribute('position');
      for(let i=0;i<attribute.count;i++) attribute.setY(i,this.sample(attribute.getX(i),attribute.getZ(i)));
      attribute.needsUpdate=true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
      mesh.geometry.computeBoundingBox();
    }
  }
  private makeBorder() {
    dispose(this.border);
    const material=new T.LineBasicMaterial({color:0xc9e4a9,opacity:.76,transparent:true});
    for(const polygon of this.map.boundary) for(const ring of polygon) {
      const points=ring.map(([x,z])=>new T.Vector3(x,this.sample(x,z)+8,z));
      this.border.add(new T.Line(new T.BufferGeometry().setFromPoints(points),material));
    }
  }
  get activeRoads() {return applyChanges(this.network.roads,this.project.roads);}
  get activeBuildings() {
    return applyChanges([...this.activeKeys].flatMap(key=>this.chunks.get(key)??[]),this.project.buildings);
  }
  async loadChunk(key:string) {
    if(!this.map.chunks.includes(key)||this.chunks.has(key)||this.pending.has(key)) return;
    this.pending.add(key);
    try{
      const data=await (await load('chunks/'+key+'.json',this.signal)).json() as Building[];
      if(!Array.isArray(data)) throw new Error('Invalid building chunk');
      if(this.signal.aborted) return;
      this.chunks.set(key,data);
      this.failed.delete(key);
      if(this.activeKeys.has(key)) this.buildingDirty=true;
    } catch(error){
      if(this.signal.aborted) return;
      this.failed.add(key);
      this.streamError='โหลดข้อมูลอาคารบางส่วนไม่สำเร็จ • '+String(error);
      this.events.error(this.streamError);
    } finally{ this.pending.delete(key); }
  }
  retry() {
    for(const key of this.failed) void this.loadChunk(key);
  }
  private stream() {
    const {x,z}=this.controls.target;
    const length=this.camera.position.distanceTo(this.controls.target), size=this.map.chunk;
    const radius=length>8500?0:length>3300?2:1;
    const ck=keyFor([x,z],size), part=ck+'/'+radius;
    if(part===this.lastPart) return;
    this.lastPart=part;
    const [cx,cz]=ck.split('_').map(Number);
    const active=new Set<string>();
    if(radius) for(let i=-radius;i<=radius;i++) for(let j=-radius;j<=radius;j++) active.add(`${cx+i}_${cz+j}`);
    this.activeKeys=active;
    for(const key of active) if(!this.failed.has(key)) void this.loadChunk(key);
    // Cache the neighborhood plus a small margin to avoid re-fetching when panning.
    for(const key of this.chunks.keys()) {
      const [i,j]=key.split('_').map(Number);
      if(Math.abs(i-cx)>4||Math.abs(j-cz)>4) this.chunks.delete(key);
    }
    this.rebuildBuildings();
    this.rebuildNetwork();
  }
  update(project:Project, selected:Set<string>) {
    const prev=this.project;
    const selectionChanged=selected!==this.selected;
    this.selected=selected;
    this.project=project;
    if(prev.terrain!==project.terrain){
      const changed=new Set([...Object.keys(prev.terrain),...Object.keys(project.terrain)].map(Number).filter(i=>prev.terrain[i]!==project.terrain[i]));
      this.sample=makeSampler(this.map,this.dem,project.terrain);
      this.updateTerrain(changed);
      this.makeBorder();
    }
    if(prev!==project||selectionChanged) {
      this.rebuildBuildings();
      this.rebuildNetwork();
      this.rebuildOverlays();
    }
  }
  rebuildBuildings() {
    this.dirty=true;
    this.buildingDirty=false;
    dispose(this.buildings);
    if(!this.visibility.buildings) return;
    const limit=this.camera.position.distanceTo(this.controls.target)>8500;
    if(limit) return;
    const {x,z}=this.controls.target;
    const batches:T.BufferGeometry[]=[];
    const shared:T.BufferGeometry[]=[];
    const vertexIDs:Building[]=[];
    for (const b of this.activeBuildings) {
      if(distance([x,z],[b.x,b.z])>7500) continue;
      const geometry=buildingGeometry(b,this.sample(b.x,b.z)-.15);
      if(this.selected.has(b.id)) {
        const mesh=new T.Mesh(geometry,selectedMaterial);
        mesh.castShadow=true;
        mesh.receiveShadow=true;
        mesh.userData.building=b;
        this.buildings.add(mesh);
        const edges=new T.LineSegments(new T.EdgesGeometry(geometry),selectedEdge);
        this.buildings.add(edges);
      } else {
        batches.push(geometry);
        const count=geometry.getAttribute('position').count/3;
        for(let i=0;i<count;i++) vertexIDs.push(b);
        shared.push(geometry);
      }
    }
    if(batches.length) {
      const geometry=new T.BufferGeometry();
      for(const name of ['position','normal','color']) {
        const total=batches.reduce((n,g)=>n+g.getAttribute(name).array.length,0);
        const flat=new Float32Array(total);
        let offset=0;
        for(const batch of batches) {
          const values=batch.getAttribute(name).array;
          flat.set(values,offset);
          offset+=values.length;
        }
        geometry.setAttribute(name,new T.BufferAttribute(flat,3));
      }
      const mesh=new T.Mesh(geometry,wall);
      mesh.castShadow=true;
      mesh.receiveShadow=true;
      mesh.userData.faceOwners=vertexIDs;
      this.buildings.add(mesh);
    }
    shared.forEach(g=>g.dispose());
  }
  rebuildNetwork(){
    this.dirty=true;
    dispose(this.networkLayer);
    const ctx=this.controls.target, key=keyFor([ctx.x,ctx.z],this.map.chunk);
    const [i,j]=key.split('_').map(Number), x=(i+.5)*this.map.chunk,z=(j+.5)*this.map.chunk;
    const near=(points:Point[])=>points.some(p=>Math.abs(p[0]-x)<6500&&Math.abs(p[1]-z)<6500);
    const high=this.camera.position.distanceTo(ctx)>8500;
    const vertices:number[]=[],colors:number[]=[];
    if(this.visibility.water && !high) {
      for(const water of this.network.streams) if(near(water.points))
        pushRibbon(vertices,colors,water,new T.Color(0x4b93a4),(a,b)=>this.sample(a,b)+.35);
    }
    if(this.visibility.roads) {
      for(const road of this.activeRoads) {
        const selected=this.selected.has(road.id);
        if(!selected && (high ? !this.project.roads[road.id] : !near(road.points))) continue;
        const start=road.points[0], end=road.points[road.points.length-1];
        const height=(x:number,z:number)=>{
          const ramp=road.kind==='design'?T.MathUtils.clamp(Math.min(distance([x,z],start),distance([x,z],end))/45,0,1):1;
          return this.sample(x,z)+.45+(road.bridge?6+Math.max(0,road.layer)*.4:0)*ramp;
        };
        const color=new T.Color(selected?0xf9c66a:road.kind==='design'?0xbcb3a2:roadColors[road.kind]??0xa19c86);
        pushRibbon(vertices,colors,road,color,height);
      }
    }
    if(this.preview.length>1) pushRibbon(vertices,colors,{points:this.preview,width:6},new T.Color(0xffcc78),(a,b)=>this.sample(a,b)+1.8);
    if(vertices.length) {
      const geometry=new T.BufferGeometry();
      geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
      geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
      this.networkLayer.add(new T.Mesh(geometry,lineMaterial));
    }
  }
  rebuildOverlays() {
    this.dirty=true;
    dispose(this.overlays);
    this.border.visible=this.visibility.boundary;
    for(const zone of this.project.zones){
      if(!this.zoneVisibility.has(zone.kind)) continue;
      let material=zoneMaterials.get(zone.kind);
      if(!material){
        material=new T.MeshBasicMaterial({color:this.zoneColors[zone.kind],transparent:true,opacity:.45,depthWrite:false,side:T.DoubleSide});
        zoneMaterials.set(zone.kind,material);
      }
      const ring=circle(zone.point,zone.radius);
      const triangles:number[]=[];
      const vertex=([x,z]:Point)=>[x,this.sample(x,z)+1.1,z];
      for(let i=1;i<ring.length;i++) triangles.push(...vertex(zone.point),...vertex(ring[i-1]),...vertex(ring[i]));
      const geometry=new T.BufferGeometry();
      geometry.setAttribute('position',new T.Float32BufferAttribute(triangles,3));
      this.overlays.add(new T.Mesh(geometry,material));
    }
    if(this.visibility.vegetation && this.project.trees.length){
      const mesh=new T.InstancedMesh(new T.IcosahedronGeometry(3,1),treeMaterial,this.project.trees.length);
      const matrix=new T.Matrix4();
      this.project.trees.forEach(({point:[x,z]},i)=>mesh.setMatrixAt(i,matrix.makeTranslation(x,this.sample(x,z)+3.3,z)));
      mesh.castShadow=true;
      this.overlays.add(mesh);
    }
  }
  private point(event:PointerEvent){
    const box=this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new T.Vector2(2*(event.clientX-box.left)/box.width-1,1-2*(event.clientY-box.top)/box.height),this.camera);
    const hit=this.ray.intersectObjects(this.terrain.children,false)[0];
    if(!hit) return null;
    const p:Point=[hit.point.x,hit.point.z];
    return inDistrict(p,this.map)?p:null;
  }
  private pickBuilding(p:Point) {
    for(const h of this.ray.intersectObjects(this.buildings.children.filter(o=>o instanceof T.Mesh),false)) {
      const b=h.object.userData.building ?? h.object.userData.faceOwners?.[h.faceIndex??-1];
      if(b) return b as Building;
    }
    if(!this.visibility.buildings) return;
    return this.activeBuildings.find(b=>distance(p,[b.x,b.z])<250 && inside(p,footprint(b)));
  }
  private pickRoad(p:Point) {
    if(!this.visibility.roads) return;
    const tolerance=Math.min(40,Math.max(3,this.camera.position.distanceTo(this.controls.target)*.008));
    let closest=tolerance, candidate:Road|undefined;
    for(const r of this.activeRoads){
      const d=lineDistance(p,r.points)-r.width/2;
      if(d<closest){candidate=r;closest=d;}
    }
    return candidate;
  }
  private attach() {
    const canvas=this.renderer.domElement, options={signal:this.signal};
    canvas.addEventListener('contextmenu',event=>event.preventDefault(),options);
    canvas.addEventListener('webglcontextlost',event=>{
      event.preventDefault();
      this.events.error('WebGL หยุดทำงาน • โหลดหน้าเว็บใหม่เพื่อกู้คืน');
    },options);
    canvas.addEventListener('pointerdown',event=>{
      if(event.button!==0||!event.isPrimary) {if(!event.isPrimary) this.origin=null;return;}
      canvas.focus({preventScroll:true});
      const p=this.point(event);
      if(!p) return;
      const selectable=['select','bulldoze'].includes(this.tool);
      const building=selectable?this.pickBuilding(p):undefined;
      const road=selectable&&!building?this.pickRoad(p):undefined;
      this.origin={x:event.clientX,y:event.clientY,point:p,building,road,multi:event.shiftKey,drag:false};
    },options);
    canvas.addEventListener('pointermove',event=>{
      if(!event.isPrimary) return;
      const p=this.point(event);
      this.hover=p;
      if(p) this.events.move(p,this.sample(...p));
      else this.events.move(null,0);
      this.drawCursor();
      const o=this.origin;
      if(!p||!o||event.pointerType==='touch'||this.tool!=='select'||!o.building||o.multi) return;
      if(!o.drag&&Math.hypot(o.x-event.clientX,o.y-event.clientY)>5) {
        o.drag=true;
        this.events.action(o.point,o.building);
      }
      if(o.drag) this.events.drag(p,p[0]-o.point[0],p[1]-o.point[1],false);
    },options);
    const finish=(event:PointerEvent,cancel=false)=>{
      if(event.button!==0&& !cancel) return;
      const o=this.origin;
      this.origin=null;
      if(!o) return;
      const p=this.point(event)??o.point;
      if(o.drag) this.events.drag(p,p[0]-o.point[0],p[1]-o.point[1],true);
      else if(!cancel&&Math.hypot(o.x-event.clientX,o.y-event.clientY)<6) this.events.action(o.point,o.building,o.road,o.multi);
    };
    canvas.addEventListener('pointerup',finishEvent=>finish(finishEvent),options);
    canvas.addEventListener('pointercancel',e=>finish(e,true),options);
    canvas.addEventListener('pointerleave',e=>{this.hover=null;this.drawCursor();this.events.move(null,0);if(this.origin)finish(e,true);},options);
    window.addEventListener('keydown',event=>{
      if(event.target instanceof HTMLElement && event.target.closest('input,select,textarea,button')) return;
      const key=event.key.toLowerCase();
      if(!event.ctrlKey&&!event.metaKey&&['w','a','s','d'].includes(key)) {this.keys.add(key);event.preventDefault();}
    },options);
    window.addEventListener('keyup',e=>this.keys.delete(e.key.toLowerCase()),options);
    window.addEventListener('blur',()=>this.keys.clear(),options);
  }
  drawCursor() {
    if(this.cursor.children.length || this.hover && this.tool!=='select') this.dirty=true;
    dispose(this.cursor);
    if(!this.hover||!['terrain','water','zoning','buildings','vegetation','roads'].includes(this.tool)) return;
    const p=this.hover, radius=['buildings','vegetation','roads'].includes(this.tool)?10:this.radius;
    const vertices=circle(p,radius,40).map(([x,z])=>new T.Vector3(x,this.sample(x,z)+1.15,z));
    this.cursor.add(new T.Line(new T.BufferGeometry().setFromPoints(vertices),cursorMaterial));
  }
  private animate=()=>{
    if(this.signal.aborted) return;
    this.frame=requestAnimationFrame(this.animate);
    const now=performance.now(),dt=Math.min(.05,(now-this.start)/1000);
    this.start=now;
    const target=this.controls.target, camera=this.camera;
    if(this.keys.size){
      const speed=Math.max(32,camera.position.distanceTo(target)*.82)*dt;
      const forward=new T.Vector3();
      camera.getWorldDirection(forward);
      forward.y=0;
      forward.normalize();
      const right=new T.Vector3(-forward.z,0,forward.x);
      const delta=forward.multiplyScalar((Number(this.keys.has('w'))-Number(this.keys.has('s')))*speed)
        .add(right.multiplyScalar((Number(this.keys.has('d'))-Number(this.keys.has('a')))*speed));
      target.add(delta);camera.position.add(delta);
    }
    this.moving=this.controls.update() || this.keys.size>0;
    if(this.moving) this.reportCamera=true;
    if(this.buildingDirty) this.rebuildBuildings();
    const zoom=camera.position.distanceTo(target);
    if(this.frameCount++%8===0 && this.reportCamera){
      this.reportCamera=false;
      this.stream();
      this.events.camera([target.x,target.z],zoom,this.controls.getAzimuthalAngle());
    }
    if(!this.dirty && !this.moving) return;
    this.dirty=false;
    (this.scene.fog as T.FogExp2).density=zoom>20000?.000003:.000018;
    this.sun.position.set(target.x-1700,3100,target.z+1200);
    this.sun.target.position.copy(target);
    this.sun.castShadow=zoom<4200;
    for(const label of this.labels){
      const [x,z]=label.point;
      const screen=new T.Vector3(x,this.sample(x,z)+24,z).project(camera);
      const show=zoom>350&&zoom<20000&&screen.z<1&&Math.abs(screen.x)<.9&&Math.abs(screen.y)<.74&&
        (label.major||distance([x,z],[target.x,target.z])<zoom*.48);
      label.element.hidden=!show;
      if(show){
        label.element.style.left=`${(1+screen.x)*50}%`;
        label.element.style.top=`${(1-screen.y)*50}%`;
      }
    }
    this.renderer.render(this.scene,camera);
  };
  dispose() {
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.controls.dispose();
    for(const group of [this.terrain,this.buildings,this.networkLayer,this.overlays,this.border,this.cursor]) dispose(group);
    this.groundMaterial.dispose();
    this.tex.dispose();
    (this.tex.image as ImageBitmap).close();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.forEach(label=>label.element.remove());
  }
}
