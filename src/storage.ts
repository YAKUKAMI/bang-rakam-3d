import { empty, type Project } from './model';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('bang-rakam-3d-municipality',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('projects');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
export async function readProject(): Promise<Project> {
  const db=await open();
  try {
    return await new Promise((resolve,reject)=>{
      const req=db.transaction('projects').objectStore('projects').get('current');
      req.onsuccess=()=>resolve(req.result ? parseProject(req.result) : empty());
      req.onerror=()=>reject(req.error);
    });
  } finally { db.close(); }
}
export async function writeProject(project: Project) {
  const db=await open();
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction('projects','readwrite');
      tx.objectStore('projects').put(envelope(project),'current');
      tx.oncomplete=()=>resolve();
      tx.onabort=tx.onerror=()=>reject(tx.error);
    });
  } finally { db.close(); }
}
export const envelope=(project:Project)=>({format:'bang-rakam-3d',version:1,dataset:'NSO-651995',project});

export function parseProject(value: unknown): Project {
  if(!value || typeof value!=='object') throw new Error('ไฟล์โปรเจกต์ไม่ถูกต้อง');
  const data=value as ReturnType<typeof envelope>;
  if(data.format!=='bang-rakam-3d'||data.version!==1||data.dataset!=='NSO-651995'||!data.project) throw new Error('ไฟล์โปรเจกต์ไม่รองรับ');
  const p=data.project;
  const dict=(v:unknown)=>v!==null && typeof v==='object' && !Array.isArray(v);
  const number=(v:unknown)=>typeof v==='number' && Number.isFinite(v);
  const point=(v:unknown)=>Array.isArray(v) && v.length===2 && v.every(number);
  const string=(v:unknown)=>typeof v==='string';
  if(!dict(p.buildings)||!dict(p.roads)||!dict(p.terrain)||!Array.isArray(p.zones)||!Array.isArray(p.trees)) throw new Error('ชั้นข้อมูลโปรเจกต์ไม่ครบ');
  if(Object.entries(p.buildings).some(([id,b])=>b!==null && (!b||b.id!==id||!point([b.x,b.z])||!number(b.height)||b.height<=0||!number(b.scale)||b.scale<=0||!number(b.angle)||!string(b.name)||!string(b.kind)||!['tag','levels','estimate','design'].includes(b.heightSource)||!Array.isArray(b.rings)||!b.rings.length||b.rings.some(r=>!Array.isArray(r)||r.length<4||!r.every(point)))))
    throw new Error('ข้อมูลอาคารในไฟล์ไม่ถูกต้อง');
  if(Object.entries(p.roads).some(([id,r])=>r!==null && (!r||r.id!==id||!Array.isArray(r.points)||r.points.length<2||!r.points.every(point)||!number(r.width)||r.width<=0||!number(r.lanes)||r.lanes<1||!Number.isInteger(r.layer)||typeof r.bridge!=='boolean'||!string(r.name)||!string(r.kind))))
    throw new Error('ข้อมูลถนนในไฟล์ไม่ถูกต้อง');
  if(Object.entries(p.terrain).some(([k,v])=>!/^\d+$/.test(k)||!number(v)) ||
     p.zones.some(z=>!z||!string(z.id)||!point(z.point)||!number(z.radius)||z.radius<=0||!['residential','commercial','industrial','agriculture','public','green','retention','protected'].includes(z.kind)) ||
     p.trees.some(t=>!t||!string(t.id)||!point(t.point))) throw new Error('ข้อมูลภูมิประเทศหรือโซนในไฟล์ไม่ถูกต้อง');
  return p;
}
export function download(name:string, data:unknown) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const anchor=document.createElement('a');
  anchor.href=url; anchor.download=name; anchor.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
