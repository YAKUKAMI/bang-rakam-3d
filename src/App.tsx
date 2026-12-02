import {useEffect,useMemo,useRef,useState,type ChangeEvent,type ReactNode} from 'react';
import {ArrowDownToLine,ArrowUpRight,Box,Check,ChevronDown,ChevronLeft,ChevronRight,Compass,Copy,Droplets,Eye,EyeOff,FolderOpen,Grid2X2,Layers3,Map,Maximize,Minus,Mountain,MousePointer2,Plus,Redo2,RotateCcw,Route,Save,Settings2,Sprout,Trash2,Undo2,X} from 'lucide-react';
import {World,worldURL,type View} from './world';
import {applyChanges,brush,buildingWarnings,circle,dimensions,distance,empty,geoJSON,inDistrict,newBuilding,roadGraph,snap,uid,unproject,zones,type BrushMode,type Building,type Point,type Project,type Road,type ZoneKind} from './model';
import {download,envelope,parseProject,readProject,writeProject} from './storage';

const tools=[
  ['select','เลือก',MousePointer2],['buildings','อาคาร',Box],['roads','ถนน',Route],['terrain','ภูมิประเทศ',Mountain],
  ['water','จัดการน้ำ',Droplets],['zoning','โซน',Grid2X2],['vegetation','ต้นไม้',Sprout],['bulldoze','รื้อถอน',Trash2],
] as const;
type Tool=(typeof tools)[number][0];
type RoadMode='straight'|'curve'|'junction'|'roundabout'|'bridge';
const terrainModes:Record<BrushMode,string>={raise:'ยกพื้น',lower:'ลดพื้น',flatten:'ปรับระดับ',smooth:'เกลี่ยพื้น',canal:'ขุดคลอง',pond:'ขุดบ่อ',levee:'สร้างคันกั้นน้ำ'};
const roadModes:Record<RoadMode,string>={straight:'ถนนต่อเนื่อง',curve:'โค้ง 3 จุด',junction:'เชื่อมทางแยก',roundabout:'วงเวียน',bridge:'สะพาน'};
const heightLabel={tag:'ความสูงจากข้อมูลต้นทาง',levels:'ประมาณจากจำนวนชั้นในข้อมูลต้นทาง',estimate:'ความสูงประมาณการ',design:'ความสูงที่กำหนดในโปรเจกต์'};
const toolHints:Record<Tool,string>={
  select:'คลิกเพื่อเลือก • Shift + คลิกเพื่อเลือกหลายรายการ',
  buildings:'คลิกบนพื้นที่เพื่อสร้างอาคารใหม่',
  roads:'คลิกจุดบนแผนที่เพื่อวางแนวถนน',
  terrain:'คลิกพื้นที่ที่ต้องการปรับระดับ',
  water:'คลิกวางแปรง • ผลลัพธ์เป็นการเปลี่ยนระดับพื้น',
  zoning:'คลิกระบายพื้นที่ตามประเภทที่เลือก',
  vegetation:'คลิกเพื่อปลูกต้นไม้ในโปรเจกต์',
  bulldoze:'คลิกอาคารหรือถนนเพื่อรื้อถอน',
};
const layerList=[
  ['buildings','อาคาร',Box,'#d9b38e'],['roads','ถนนและสะพาน',Route,'#c9bea2'],
  ['water','แม่น้ำและคลอง',Droplets,'#73bdd0'],['vegetation','ต้นไม้ในโปรเจกต์',Sprout,'#8ab881'],
  ['boundary','ขอบเขตเทศบาล',Map,'#d9da93'],
] as const;
type Selection={ids:Set<string>; buildings:Building[]; road?:Road};
type History={past:Project[]; now:Project; future:Project[]};
const noSelection=():Selection=>({ids:new Set(),buildings:[]});
const initialHistory=(now=empty()):History=>({past:[],now,future:[]});
const zoneKeys=Object.keys(zones) as ZoneKind[];
const format=new Intl.NumberFormat('en-US');
const coordinate=(p:Point)=>`${p[1].toFixed(5)}° N  ${p[0].toFixed(5)}° E`;

function IconButton({label,children,onClick,disabled=false,active=false}:{label:string;children:ReactNode;onClick:()=>void;disabled?:boolean;active?:boolean}) {
  return <button type="button" className={'icon-btn'+(active?' active':'')} aria-label={label} title={label} disabled={disabled} onClick={onClick}>{children}</button>;
}
function Numeric({label,value,min,max,step=1,unit,onChange}:{label:string;value:number;min:number;max:number;step?:number;unit:string;onChange:(v:number)=>void}) {
  return <label className="number-line"><span>{label}</span><span className="number-field"><input key={value} type="number" aria-label={label} defaultValue={+value.toFixed(2)} min={min} max={max} step={step}
    onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();if(e.key==='Escape'){e.currentTarget.value=String(+value.toFixed(2));e.currentTarget.blur();}}}
    onBlur={e=>{const n=e.currentTarget.valueAsNumber;if(Number.isFinite(n)&&n>=min&&n<=max&&Math.abs(n-value)>.0001)onChange(n);else e.currentTarget.value=String(+value.toFixed(2));}}/><small>{unit}</small></span></label>;
}
function Range({label,value,min,max,unit,onChange}:{label:string;value:number;min:number;max:number;unit:string;onChange:(v:number)=>void}){
  return <label className="range"><span>{label}<b>{value} {unit}</b></span><input aria-label={label} type="range" value={value} min={min} max={max} onChange={e=>onChange(+e.currentTarget.value)}/></label>;
}

export function App(){
  const host=useRef<HTMLDivElement>(null);
  const file=useRef<HTMLInputElement>(null);
  const worldRef=useRef<World|null>(null);
  const [world,setWorld]=useState<World|null>(null);
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const [history,setHistory]=useState<History>(()=>initialHistory());
  const [storageReady,setStorageReady]=useState(false);
  const [storageStatus,setStorageStatus]=useState('กำลังเปิดโปรเจกต์');
  const [toast,setToast]=useState('');
  const [tool,setTool]=useState<Tool>('select');
  const [selection,select]=useState<Selection>(noSelection);
  const [transient,setTransient]=useState<Project|null>(null);
  const [before,setBefore]=useState(false);
  const [view,setView]=useState<View>('3d');
  const [panel,setPanel]=useState<'layers'|'properties'>('layers');
  const [panelOpen,setPanelOpen]=useState(()=>!matchMedia('(max-width: 760px)').matches);
  const [menu,setMenu]=useState<'file'|'settings'|null>(null);
  const [modal,setModal]=useState<'reset'|null>(null);
  const [radius,setRadius]=useState(128);
  const [power,setPower]=useState(10);
  const [brushMode,setBrushMode]=useState<BrushMode>('raise');
  const [zone,setZone]=useState<ZoneKind>('residential');
  const [visibleZones,setVisibleZones]=useState(new Set<string>(zoneKeys));
  const [layers,setLayers]=useState({buildings:true,roads:true,water:true,vegetation:true,boundary:true});
  const [contours,setContours]=useState(false);
  const [roadMode,setRoadMode]=useState<RoadMode>('straight');
  const [roadWidth,setRoadWidth]=useState(7);
  const [lanes,setLanes]=useState(2);
  const [snapping,setSnapping]=useState(true);
  const [draft,setDraft]=useState<Point[]>([]);
  const [cursor,setCursor]=useState<{point:Point|null;y:number}>({point:null,y:0});
  const [camera,setCamera]=useState<{point:Point;zoom:number;bearing:number}>({point:[0,0],zoom:0,bearing:0});
  const [cameraStatus,setCameraStatus]=useState('');
  const source=useMemo(empty,[]);
  const current=before?source:transient??history.now;
  const callbacks=useRef({action:(_p:Point,_b?:Building,_r?:Road,_multi?:boolean)=>{},drag:(_p:Point,_dx:number,_dz:number,_done:boolean)=>{}});
  const dragBase=useRef<Building[]|null>(null);
  const editCount=Object.keys(history.now.buildings).length+Object.keys(history.now.roads).length+Object.keys(history.now.terrain).length+history.now.zones.length+history.now.trees.length;

  useEffect(()=>{
    let alive=true;
    readProject().then(p=>{if(alive){setHistory(initialHistory(p));setStorageStatus('บันทึกอัตโนมัติ');setStorageReady(true);}})
      .catch(()=>{if(alive){setStorageStatus('เปิดที่เก็บโปรเจกต์ไม่ได้');setToast('เปิดโปรเจกต์ในเครื่องไม่ได้ • ใช้ไฟล์ JSON เพื่อสำรองงาน');setStorageReady(true);}});
    return ()=>{alive=false;};
  },[]);
  useEffect(()=>{
    if(!storageReady||!history.past.length&&!history.future.length&&editCount===0) return;
    setStorageStatus('กำลังบันทึก');
    writeProject(history.now).then(()=>setStorageStatus('บันทึกอัตโนมัติแล้ว')).catch(()=>setStorageStatus('บันทึกในเครื่องไม่สำเร็จ'));
  },[history.now,storageReady]);
  useEffect(()=>{
    const abort=new AbortController();
    setError('');
    setWorld(null);
    if(host.current) void World.create(host.current,{
      move:(point,y)=>setCursor({point,y}), camera:(point,zoom,bearing)=>setCamera({point,zoom,bearing}),
      action:(p,b,r,m)=>callbacks.current.action(p,b,r,m), drag:(p,dx,dz,done)=>callbacks.current.drag(p,dx,dz,done),
      ready:w=>{worldRef.current=w;setWorld(w);},error:setError,
    },abort.signal).catch(e=>{if(!abort.signal.aborted)setError(String(e));});
    return ()=>{abort.abort();worldRef.current?.dispose();worldRef.current=null;};
  },[attempt]);
  useEffect(()=>{
    if(!world)return;
    world.update(current,selection.ids);
  },[world,current,selection.ids]);
  useEffect(()=>{
    if(!world)return;
    world.visibility=layers;
    world.zoneVisibility=visibleZones;
    world.zoneColors=Object.fromEntries(zoneKeys.map(z=>[z,zones[z][1]]));
    world.contourUniform.value=Number(contours);
    world.rebuildNetwork(); world.rebuildBuildings(); world.rebuildOverlays();
  },[world,layers,visibleZones,contours]);
  useEffect(()=>{if(world){world.tool=before?'select':tool;world.radius=radius;world.drawCursor();}},[world,tool,radius,before]);
  useEffect(()=>{
    if(world){world.preview=before?[]:draft;world.rebuildNetwork();}
  },[world,draft,before]);
  useEffect(()=>{
    if(!toast)return;
    const t=window.setTimeout(()=>setToast(''),3800);
    return ()=>clearTimeout(t);
  },[toast]);

  function commit(next:Project){
    setTransient(null);
    setHistory(h=>({past:[...h.past.slice(-39),h.now],now:next,future:[]}));
  }
  function undo(){
    setTransient(null);select(noSelection());setBefore(false);setDraft([]);
    setHistory(h=>h.past.length?{past:h.past.slice(0,-1),now:h.past[h.past.length-1],future:[h.now,...h.future]}:h);
  }
  function redo(){
    setTransient(null);select(noSelection());setBefore(false);setDraft([]);
    setHistory(h=>h.future.length?{past:[...h.past,h.now],now:h.future[0],future:h.future.slice(1)}:h);
  }
  function chooseTool(key:Tool){
    setTool(key);setBefore(false);setDraft([]);setPanel(key==='select'?'layers':'properties');setPanelOpen(true);select(noSelection());
    if(key==='terrain')setBrushMode('raise');
    if(key==='water')setBrushMode('canal');
  }
  function inspect(b?:Building,r?:Road,multi=false){
    setPanel('properties');setPanelOpen(true);
    if(b){
      const items=multi?(selection.ids.has(b.id)?selection.buildings.filter(a=>a.id!==b.id):[...selection.buildings,b]):[b];
      select({ids:new Set(items.map(a=>a.id)),buildings:items});
    }else if(r) select({ids:new Set([r.id]),buildings:[],road:r});
    else select(noSelection());
  }
  function updateBuildings(buildings:Building[], selectItems=buildings){
    const next={...history.now,buildings:{...history.now.buildings}};
    for(const b of buildings)next.buildings[b.id]=b;
    commit(next);
    select({ids:new Set(selectItems.map(b=>b.id)),buildings:selectItems});
  }
  function remove(b?:Building,r?:Road){
    if(before)return;
    if(b||selection.buildings.length&&!r){
      const next={...history.now,buildings:{...history.now.buildings}};
      for(const item of b?[b]:selection.buildings) next.buildings[item.id]=null;
      commit(next);
    }else if(r??selection.road){
      const road=r??selection.road!;
      commit({...history.now,roads:{...history.now.roads,[road.id]:null}});
    }else return;
    select(noSelection());
  }
  function newRoad(points:Point[]){
    if(!world||points.length<2)return;
    if(points.slice(1).every((p,i)=>distance(p,points[i])<2)){setToast('เลือกจุดถนนให้ห่างกัน');return;}
    if(points.some((p,i)=>!inDistrict(p,world.map)||(i>0&&!inDistrict([(p[0]+points[i-1][0])/2,(p[1]+points[i-1][1])/2],world.map)))){
      setToast('แนวถนนต้องอยู่ในขอบเขตเทศบาล');
      return;
    }
    const r:Road={id:uid(),points,width:roadWidth,lanes,bridge:roadMode==='bridge',layer:roadMode==='bridge'?1:0,kind:'design',name:roadMode==='roundabout'?'วงเวียนใหม่':'ถนนใหม่'};
    commit({...history.now,roads:{...history.now.roads,[r.id]:r}});
    setDraft([]);
    setTool('select');inspect(undefined,r);
  }
  callbacks.current.action=(p,b,r,multi)=>{
    if(!world||!storageReady)return;
    if(before||tool==='select'){inspect(b,r,multi);return;}
    if(tool==='bulldoze'){if(b||r)remove(b,r);return;}
    if(tool==='buildings'){
      const item=newBuilding(p);
      updateBuildings([item]);setTool('select');setPanel('properties');return;
    }
    if(tool==='roads'){
      const q=snapping?snap(p,world.activeRoads,35):p;
      if(roadMode==='roundabout'){newRoad(circle(q,Math.max(24,roadWidth*2),32));return;}
      const next=[...draft,q];
      if(roadMode==='curve'&&next.length===3) {
        const [a,c,b]=next;
        newRoad(Array.from({length:25},(_,i)=>{const t=i/24,s=1-t;return [s*s*a[0]+2*s*t*c[0]+t*t*b[0],s*s*a[1]+2*s*t*c[1]+t*t*b[1]];}));
      }else if((roadMode==='bridge'||roadMode==='junction')&&next.length===2) newRoad(next);
      else setDraft(next);
      return;
    }
    if(tool==='terrain'||tool==='water'){
      const r=brushMode==='canal'?Math.max(64,radius*.65):radius;
      commit(brush(history.now,world.map,world.dem,p,r,power,brushMode));return;
    }
    if(tool==='zoning'){commit({...history.now,zones:[...history.now.zones,{id:uid(),point:p,radius,kind:zone}]});return;}
    if(tool==='vegetation')commit({...history.now,trees:[...history.now.trees,{id:uid(),point:p}]});
  };
  callbacks.current.drag=(_p,dx,dz,done)=>{
    if(before||!world||!storageReady)return;
    const items=dragBase.current??selection.buildings;
    if(!items.length)return;
    dragBase.current=items;
    const moved=items.map(b=>({...b,x:b.x+dx,z:b.z+dz}));
    if(done){dragBase.current=null;updateBuildings(moved);}
    else setTransient({...history.now,buildings:{...history.now.buildings,...Object.fromEntries(moved.map(b=>[b.id,b]))}});
  };
  useEffect(()=>{
    const handler=(e:KeyboardEvent)=>{
      if(e.target instanceof HTMLElement&&e.target.closest('input,textarea,select'))return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?redo():undo();return;}
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='y'){e.preventDefault();redo();return;}
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();void save();return;}
      if(e.key==='Escape'){setDraft([]);select(noSelection());setMenu(null);setModal(null);}
      if(e.key==='Delete' && selection.ids.size) remove();
      if(e.key==='Enter' && tool==='roads' && draft.length>=2 && roadMode==='straight') newRoad(draft);
      if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&/^[1-8]$/.test(e.key)) chooseTool(tools[+e.key-1][0]);
    };
    window.addEventListener('keydown',handler);
    return ()=>window.removeEventListener('keydown',handler);
  });
  function changeView(mode:View){world?.setView(mode);setView(mode);setCameraStatus(mode==='2d'?'มุมมองจากด้านบน':mode==='street'?'มุมมองระดับถนน':'มุมมอง Perspective');}
  function goTo(mode:'overview'|'town'){
    world?.setView('3d');setView('3d');
    if(mode==='overview')world?.overview();
    else world?.town();
    setCameraStatus(mode==='overview'?'ภาพรวมเทศบาล':'ใจกลางเทศบาล');
  }
  async function save(){
    try{await writeProject(history.now);setStorageStatus('บันทึกในเครื่องแล้ว');setToast('บันทึกโปรเจกต์ในเครื่องแล้ว');}
    catch{setStorageStatus('บันทึกในเครื่องไม่สำเร็จ');setToast('บันทึกในเครื่องไม่สำเร็จ • ส่งออก JSON เพื่อสำรองงาน');}
  }
  async function openFile(event:ChangeEvent<HTMLInputElement>){
    const f=event.target.files?.[0];
    event.target.value='';
    if(!f)return;
    try{const data=parseProject(JSON.parse(await f.text()));commit(data);setBefore(false);select(noSelection());setToast('เปิดโปรเจกต์แล้ว');}
    catch(e){setToast(e instanceof Error?e.message:'เปิดไฟล์ไม่ได้');}
  }
  function comparison(value:boolean){setBefore(value);select(noSelection());setDraft([]);setTransient(null);}
  function updateRoad(r:Road){commit({...history.now,roads:{...history.now.roads,[r.id]:r}});inspect(undefined,r);}
  const selectedBuildings=selection.buildings.map(b=>current.buildings[b.id]??b);
  const building=selectedBuildings[0];
  const road=selection.road;
  const warnings=useMemo(()=>{
    if(!building||!world)return [];
    try{return buildingWarnings(building,world.activeBuildings,world.network,world.activeRoads,world.map);}
    catch{return ['ตรวจสอบรูปทรงอาคารไม่ได้'];}
  },[world,building,current]);
  const pickedSize=building?dimensions(building):null;
  const coords=world?coordinate(unproject(world.map,cursor.point??camera.point)):'';
  const extent=world?.map.bounds;
  const mapRect=extent?{width:extent[2]-extent[0],height:extent[3]-extent[1]}:null;

  return <main className="editor">
    <div className="world" ref={host}/>
    <div className="world-vignette"/>
    <header className="topbar">
      <div className="brand"><span className="logo"><Layers3 size={22}/></span><div><h1>Bang Rakam<span> 3D</span></h1><p>URBAN PLANNING STUDIO</p></div></div>
      <div className="top-center">
        <div className="segmented comparison" aria-label="เปรียบเทียบผังเมือง">
          <button className={before?'chosen':''} onClick={()=>comparison(true)} aria-pressed={before}>Before</button>
          <button className={!before?'chosen':''} onClick={()=>comparison(false)} aria-pressed={!before}>After</button>
        </div>
        <div className="top-divider"/>
        <IconButton label="เลิกทำ" disabled={!history.past.length} onClick={undo}><Undo2 size={17}/></IconButton>
        <IconButton label="ทำซ้ำ" disabled={!history.future.length} onClick={redo}><Redo2 size={17}/></IconButton>
      </div>
      <div className="top-actions">
        <span className="save-state"><i/>{storageStatus}</span>
        <button className="save" aria-label="บันทึก" disabled={!storageReady} onClick={save}><Save size={16}/><span>บันทึก</span></button>
        <IconButton label="ไฟล์โปรเจกต์" active={menu==='file'} onClick={()=>setMenu(menu==='file'?null:'file')}><FolderOpen size={19}/></IconButton>
        <IconButton label="การตั้งค่า" active={menu==='settings'} onClick={()=>setMenu(menu==='settings'?null:'settings')}><Settings2 size={19}/></IconButton>
      </div>
      {menu&&<div className="dropdown">
        {menu==='file'?<>
          <button onClick={()=>{file.current?.click();setMenu(null);}}><FolderOpen size={16}/>เปิดไฟล์โปรเจกต์</button>
          <button onClick={()=>{download('bang-rakam-project.json',envelope(history.now));setMenu(null);}}><ArrowDownToLine size={16}/>ส่งออก Project JSON</button>
          <button disabled={!world} onClick={()=>{if(world)download('bang-rakam-edits.geojson',geoJSON(world.map,history.now));setMenu(null);}}><ArrowDownToLine size={16}/>ส่งออก GeoJSON การแก้ไข</button>
          <button disabled={!world} onClick={()=>{if(world){const graph=roadGraph(applyChanges(world.network.roads,history.now.roads));download('bang-rakam-road-network.json',{crs:'EPSG:4326',nodes:Object.fromEntries(Object.entries(graph.nodes).map(([id,p])=>[id,unproject(world.map,p)])),edges:graph.edges});}setMenu(null);}}><Route size={16}/>ส่งออกโครงข่ายถนน</button>
          <button className="danger" onClick={()=>{setModal('reset');setMenu(null);}}><RotateCcw size={16}/>รีเซ็ตการแก้ไข</button>
        </>:<>
          <button onClick={()=>setContours(!contours)}><Mountain size={16}/>{contours?'ซ่อน':'แสดง'}เส้นชั้นความสูง 5 ม.</button>
          <button onClick={()=>{changeView(view==='street'?'3d':'street');setMenu(null);}}><Compass size={16}/>มุมมองระดับถนน</button>
          <button onClick={()=>{goTo('town');setMenu(null);}}><Map size={16}/>ไปใจกลางเทศบาล</button>
        </>}
      </div>}
    </header>
    <input ref={file} type="file" accept=".json,application/json" hidden onChange={openFile}/>
    <div className="map-heading"><div className="region"><i/> พิษณุโลก / ประเทศไทย</div><h2>เทศบาลตำบลบางระกำ</h2><p>{world?`${world.map.area.toFixed(2)} ตร.กม. · เขตสำรวจ สสช.`:'กำลังเตรียมข้อมูลภูมิศาสตร์'}</p></div>
    {before&&<div className="before-marker"><Eye size={15}/> ผังเดิม</div>}
    <div className={'aside-wrap'+(!panelOpen?' collapsed':'')}>
      <IconButton label={panelOpen?'ซ่อนแผงด้านข้าง':'เปิดแผงด้านข้าง'} onClick={()=>setPanelOpen(!panelOpen)}>{panelOpen?<ChevronRight size={15}/>:<ChevronLeft size={15}/>}</IconButton>
      {panelOpen&&<aside className="sidebar" aria-label="แผงตัวแก้ไข">
        <div className="tabs">
          <button className={panel==='layers'?'on':''} onClick={()=>setPanel('layers')}><Layers3 size={15}/>ชั้นข้อมูล</button>
          <button className={panel==='properties'?'on':''} onClick={()=>setPanel('properties')}><Settings2 size={15}/>คุณสมบัติ</button>
        </div>
        <div className="panel-body">
          {panel==='layers'?<>
            <h3>ชั้นข้อมูลแผนที่</h3>
            <div className="layer-list">{layerList.map(([key,label,Icon,color])=><button key={key} aria-pressed={layers[key]} onClick={()=>setLayers({...layers,[key]:!layers[key]})}>
              <span className="layer-icon" style={{color}}><Icon size={15}/></span><span>{label}</span>{layers[key]?<Eye size={14}/>:<EyeOff size={14}/>}
            </button>)}</div>
            <div className="panel-divider"/>
            <button className="contour-toggle" aria-pressed={contours} onClick={()=>setContours(!contours)}><Mountain size={16}/><span>เส้นชั้นความสูง</span><i className={contours?'switch checked':'switch'}/></button>
            <details className="zone-layers"><summary>โซนผังเมือง <ChevronDown size={14}/></summary>
              {zoneKeys.map(key=><label key={key}><input type="checkbox" checked={visibleZones.has(key)} onChange={()=>{const next=new Set(visibleZones);next.has(key)?next.delete(key):next.add(key);setVisibleZones(next);}}/><i style={{background:zones[key][1]}}/>{zones[key][0]}</label>)}
            </details>
            <div className="source-card"><span><i/>แหล่งข้อมูลภูมิศาสตร์</span><p>พื้นที่ตาม polygon 1.64 ตร.กม. เอกสารเทศบาลระบุ 3.1 ตร.กม.</p><p>ขอบเขตสำรวจ สสช. · 651995<br/>OpenStreetMap · Mapzen DEM{world?.map.source.buildings&&<><br/>Overture Maps · รูปทรงอาคาร</>}{world?.map.source.imagery&&<><br/>Copernicus Sentinel-2 · ม.ค. 2025</>}</p><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">ข้อมูลและสิทธิ์การใช้งาน <ArrowUpRight size={12}/></a></div>
          </>:building?<>
            <div className="inspect-heading"><Box size={20}/><div><h3>{selectedBuildings.length>1?`อาคาร ${selectedBuildings.length} หลัง`:building.name||'อาคาร'}</h3><p>{building.osm?'OpenStreetMap':building.dataSource?'Overture Maps':'ชั้นออกแบบ'} · {building.kind}</p></div></div>
            {pickedSize&&<p className="stat-line">{pickedSize[0].toFixed(1)} × {pickedSize[1].toFixed(1)} ม.</p>}
            <p className="micro">{world?coordinate(unproject(world.map,[building.x,building.z])):''}</p>
            <p className="height-source">{before?building.height.toFixed(1)+' ม. · ':''}{heightLabel[building.heightSource]}</p>
            {building.dataSource&&<p className="micro">ที่มา {building.dataSource}{building.confidence!=null&&` · คะแนนความเชื่อมั่น \${Math.round(building.confidence*100)}%`}</p>}
            {!before&&<>
              <Numeric label="ความสูง" unit="ม." value={building.height} min={1} max={300} step={.1} onChange={height=>updateBuildings(selectedBuildings.map(b=>({...b,height,heightSource:'design'})))}/>
              <Numeric label="หมุน" unit="°" value={building.angle} min={-360} max={360} onChange={angle=>updateBuildings(selectedBuildings.map(b=>({...b,angle})))}/>
              <Numeric label="ขนาด" unit="×" value={building.scale} min={.1} max={20} step={.1} onChange={scale=>updateBuildings(selectedBuildings.map(b=>({...b,scale})))}/>
              <Numeric label="ตำแหน่ง X" unit="ม." value={building.x} min={-100000} max={100000} step={.1} onChange={x=>updateBuildings(selectedBuildings.map(b=>({...b,x:b.x+x-building.x})))}/>
              <Numeric label="ตำแหน่ง Z" unit="ม." value={building.z} min={-100000} max={100000} step={.1} onChange={z=>updateBuildings(selectedBuildings.map(b=>({...b,z:b.z+z-building.z})))}/>
              <div className="panel-actions"><button onClick={()=>{const copies=selectedBuildings.map(({osm:_original,dataSource:_source,confidence:_confidence,externalId:_external,...b})=>({...b,id:uid(),x:b.x+20,heightSource:'design' as const}));updateBuildings(copies);}}><Copy size={15}/>ทำสำเนา</button><button className="danger" onClick={()=>remove()}><Trash2 size={15}/>ลบ</button></div>
            </>}
            {!!warnings.length&&<ul className="warnings">{warnings.map(w=><li key={w}>{w}</li>)}</ul>}
            {(building.osm||building.externalId)&&<a className="source-link" href={building.osm?'https://www.openstreetmap.org/'+building.osm:'https://docs.overturemaps.org/guides/buildings/'} target="_blank" rel="noreferrer">ดูวัตถุต้นทาง <ArrowUpRight size={12}/></a>}
          </>:road?<>
            <div className="inspect-heading"><Route size={20}/><div><h3>{road.name||'ถนน'}</h3><p>{road.kind==='design'?'ชั้นออกแบบ':'OpenStreetMap'} · {road.bridge?'สะพาน':road.kind}</p></div></div>
            <p className="stat-line">{format.format(Math.round(road.points.slice(1).reduce((sum,p,i)=>sum+distance(p,road.points[i]),0)))} ม. · {road.lanes} ช่องจราจร</p>
            {!before&&<>
              <Numeric label="ความกว้าง" unit="ม." value={road.width} min={1} max={80} step={.1} onChange={width=>updateRoad({...road,width})}/>
              <Numeric label="ช่องจราจร" unit="ช่อง" value={road.lanes} min={1} max={16} onChange={count=>updateRoad({...road,lanes:Math.round(count)})}/>
              <button className="aside-action danger" onClick={()=>remove()}><Trash2 size={15}/>ลบถนน</button>
            </>}
          </>:<>
            <h3>{tools.find(t=>t[0]===tool)?.[1]}</h3><p className="panel-description">{toolHints[tool]}</p>
            {(tool==='terrain'||tool==='water')&&<>
              <div className="mode-grid">{(tool==='terrain'?['raise','lower','flatten','smooth'] as const:['canal','pond','levee'] as const).map(mode=><button key={mode} aria-pressed={mode===brushMode} onClick={()=>setBrushMode(mode)}>{terrainModes[mode]}</button>)}</div>
              <Range label="รัศมีแปรง" value={radius} min={64} max={450} unit="ม." onChange={setRadius}/>
              <Range label="ความแรง" value={power} min={1} max={40} unit="ม." onChange={setPower}/>
              <p className="stat-line">ระดับพื้น {cursor.point?cursor.y.toFixed(1):'—'} ม.</p>
            </>}
            {tool==='roads'&&<>
              <div className="mode-grid">{Object.entries(roadModes).map(([id,label])=><button key={id} aria-pressed={roadMode===id} onClick={()=>{setRoadMode(id as RoadMode);setDraft([]);if(id==='junction')setSnapping(true);}}>{label}</button>)}</div>
              <Numeric label="ความกว้างถนน" unit="ม." value={roadWidth} min={1} max={80} step={.1} onChange={setRoadWidth}/>
              <Numeric label="จำนวนช่องจราจร" unit="ช่อง" value={lanes} min={1} max={16} onChange={n=>setLanes(Math.round(n))}/>
              <label className="checkbox"><input type="checkbox" checked={snapping} onChange={e=>setSnapping(e.currentTarget.checked)}/>เชื่อมกับถนนใกล้เคียง</label>
              <p className="stat-line">จุดที่วางแล้ว {draft.length}</p>
              <div className="panel-actions"><button disabled={draft.length<2||roadMode!=='straight'} onClick={()=>newRoad(draft)}><Check size={15}/>สร้างถนน</button><button disabled={!draft.length} onClick={()=>setDraft([])}>ล้างจุด</button></div>
            </>}
            {tool==='zoning'&&<>
              <div className="zone-picker">{zoneKeys.map(key=><button key={key} aria-pressed={zone===key} onClick={()=>setZone(key)}><i style={{background:zones[key][1]}}/>{zones[key][0]}</button>)}</div>
              <Range label="รัศมีโซน" value={radius} min={64} max={450} unit="ม." onChange={setRadius}/>
            </>}
          </>}
        </div>
      </aside>}
    </div>
    {extent&&mapRect&&<div className="minimap"><div className="minimap-head"><span><Map size={15}/>แผนที่ย่อ</span><IconButton label="ภาพรวมเทศบาล" onClick={()=>goTo('overview')}><Maximize size={14}/></IconButton></div>
      <button className="mini-viewport" title="คลิกเพื่อย้ายกล้อง" aria-label="แผนที่ย่อ คลิกเพื่อย้ายกล้อง" onClick={e=>{
        const box=e.currentTarget.getBoundingClientRect();
        if(!e.detail){goTo('town');return;}
        world?.look([extent[0]+(e.clientX-box.left)/box.width*mapRect.width,extent[1]+(e.clientY-box.top)/box.height*mapRect.height],Math.min(camera.zoom,5300));
      }}>
        <img src={worldURL+'ground.webp'} alt="ขอบเขตเทศบาลบางระกำ"/>
        <svg viewBox={`${extent[0]} ${extent[1]} ${mapRect.width} ${mapRect.height}`} preserveAspectRatio="none" aria-hidden="true">{world.map.boundary.map((poly,i)=><polygon key={i} points={poly[0].map(p=>p.join(',')).join(' ')}/>)}</svg>
        <i className="minimap-eye" style={{left:`${(camera.point[0]-extent[0])/mapRect.width*100}%`,top:`${(camera.point[1]-extent[1])/mapRect.height*100}%`}}/>
        <span className="minimap-north">N</span>
      </button>
      <div className="mini-foot"><span>{coords}</span></div>
    </div>}
    <div className={'camera-tools'+(panelOpen?' offset':'')}>
      <div className="compass" title="ทิศเหนือ"><span style={{transform:`rotate(${camera.bearing}rad)`}}><Compass size={23}/></span><b>N</b></div>
      <div className="camera-stack">
        <IconButton label="ซูมเข้า" onClick={()=>world?.zoom(.72)}><Plus size={19}/></IconButton>
        <IconButton label="ซูมออก" onClick={()=>world?.zoom(1.37)}><Minus size={19}/></IconButton>
        <IconButton label="กลับภาพรวมเทศบาล" onClick={()=>goTo('overview')}><Maximize size={17}/></IconButton>
      </div>
      <div className="segmented views" aria-label="มุมมองกล้อง"><button aria-pressed={view==='2d'} className={view==='2d'?'chosen':''} onClick={()=>changeView('2d')}>2D</button><button aria-pressed={view==='3d'} className={view==='3d'?'chosen':''} onClick={()=>changeView('3d')}>3D</button></div>
      {cameraStatus&&<span className="sr-only" role="status">{cameraStatus}</span>}
    </div>
    <div className="tools-dock"><p className="tool-hint">{before?'กำลังดูข้อมูลต้นฉบับ':toolHints[tool]}</p>
      <nav className="toolbar" aria-label="เครื่องมือแก้ไข">
        {tools.map(([key,label,Icon],i)=><button title={label+' ('+(i+1)+')'} aria-pressed={tool===key&&!before} aria-label={label} key={key} onClick={()=>chooseTool(key)}><Icon size={21}/><span>{label}</span></button>)}
      </nav>
    </div>
    <footer className="statusbar"><span><i/> {world?'โลก 3D พร้อมใช้งาน':'กำลังโหลดโลก 3D'}</span><span className="status-data">{world?format.format(world.map.counts.buildings)+' รอยเท้าอาคาร': 'ข้อมูลเทศบาลตำบลบางระกำ'} <b>·</b> {editCount?format.format(editCount)+' รายการแก้ไข':'ผังต้นฉบับ'}</span><span className="keyboard-help"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> เคลื่อนที่ <b>·</b> คลิกขวาลากเพื่อหมุน</span><span>{cursor.point?`สูง ${cursor.y.toFixed(1)} ม.`:camera.zoom?`ระยะกล้อง ${format.format(Math.round(camera.zoom))} ม.`:'UTM 47N'}</span></footer>
    {!world&&<div className="load-mask"><div className="load-card"><span className="logo"><Layers3 size={23}/></span><h2>{error?'โหลดข้อมูลภูมิศาสตร์ไม่สำเร็จ':'กำลังโหลดเทศบาลตำบลบางระกำ'}</h2><p>{error||'กำลังเตรียมขอบเขต ภูมิประเทศ และโครงข่ายถนน'}</p>{error?<button className="save" onClick={()=>setAttempt(a=>a+1)}><RotateCcw size={16}/>ลองอีกครั้ง</button>:<div className="loader"/>}</div></div>}
    {world&&error&&<div className="toast error" role="alert"><span>{error}</span><button onClick={()=>{setError('');world.retry();}}>ลองอีกครั้ง</button><button aria-label="ปิดข้อความ" onClick={()=>setError('')}><X size={15}/></button></div>}
    {toast&&<div className="toast" role="status"><Check size={17}/>{toast}</div>}
    {modal==='reset'&&<div className="modal-mask"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="reset-title"><h2 id="reset-title">รีเซ็ตการแก้ไขทั้งหมด</h2><p>กลับไปใช้ข้อมูลต้นฉบับของเทศบาล คุณสามารถเลิกทำได้ในเซสชันนี้</p><div className="panel-actions"><button onClick={()=>setModal(null)}>ยกเลิก</button><button className="danger" onClick={()=>{commit(empty());comparison(false);setModal(null);setToast('รีเซ็ตการแก้ไขแล้ว');}}>รีเซ็ต</button></div></div></div>}
  </main>;
}
