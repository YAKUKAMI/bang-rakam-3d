import {expect,test,type Page} from '@playwright/test';
import {PerspectiveCamera,Spherical,Vector3} from 'three';
import {keyFor,makeSampler,type Building,type Manifest} from '../src/model';

const ready=(page:Page)=>expect(page.getByText('โลก 3D พร้อมใช้งาน',{exact:true})).toBeVisible();
const toolbar=(page:Page,name:string)=>page.getByRole('navigation',{name:'เครื่องมือแก้ไข'}).getByRole('button',{name,exact:true});
const surface=async(page:Page)=>{
  const box=await page.locator('canvas').boundingBox();
  if(!box)throw new Error('No canvas');
  return {box,click:(dx=0,dy=0)=>page.mouse.click(box.x+box.width*.5+dx,box.y+box.height*.5+dy)};
};
async function zoomTown(page:Page) {
  await page.getByRole('button',{name:'ซูมเข้า',exact:true}).click();
  await page.getByRole('button',{name:'ซูมเข้า',exact:true}).click();
}
async function data(page:Page) {
  const manifest=await (await page.request.get('/municipality/manifest.json')).json() as Manifest;
  const dem=new Float32Array(Uint8Array.from(await (await page.request.get('/municipality/elevation.f32')).body()).buffer);
  const town=manifest.places.find(p=>p.name.includes('บางระกำ')&&p.kind==='town')??manifest.places.find(p=>p.name.includes('บางระกำ'))!;
  return {manifest,dem,town};
}
test('renders mapped district, picks and drags a mapped building, saves and reopens edits',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/');
  await ready(page);
  await zoomTown(page);
  const {manifest,dem,town}=await data(page);
  expect(manifest.boundaryProperties.shapeID).toBe('651995');
  expect(manifest.area).toBe(1.64);
  const {box,click}=await surface(page);
  const sample=makeSampler(manifest,dem,{});
  const camera=new PerspectiveCamera(49,box.width/box.height,.8,160000);
  const target=new Vector3(town.x,sample(town.x,town.z),town.z);
  camera.position.copy(target).add(new Vector3().setFromSpherical(new Spherical(1640*.72*.72,.94,.27)));
  camera.lookAt(target);camera.updateMatrixWorld();
  const keys=manifest.chunks.filter(k=>{
    const [x,z]=k.split('_').map(Number),[i,j]=keyFor([town.x,town.z],manifest.chunk).split('_').map(Number);
    return Math.abs(i-x)<=1&&Math.abs(j-z)<=1;
  });
  const candidates=(await Promise.all(keys.map(async k=>await (await page.request.get('/municipality/chunks/'+k+'.json')).json() as Building[]))).flat()
    .sort((a,b)=>Math.hypot(a.x-town.x,a.z-town.z)-Math.hypot(b.x-town.x,b.z-town.z));
  let chosen: {x:number;y:number}|undefined;
  for(const item of candidates.slice(0,9)) {
    const v=new Vector3(item.x,sample(item.x,item.z)+item.height*.9,item.z).project(camera);
    const x=box.x+(1+v.x)*box.width/2,y=box.y+(1-v.y)*box.height/2;
    await page.mouse.click(x,y);
    if(await page.getByRole('link',{name:'ดูวัตถุต้นทาง'}).count()){chosen={x,y};break;}
  }
  expect(chosen).toBeDefined();
  if(!chosen) throw new Error('No mapped building was selected');
  await expect(page.getByRole('link',{name:'ดูวัตถุต้นทาง'})).toHaveAttribute('href',/docs.overturemaps.org\/guides\/buildings/);
  const locationX=page.getByRole('spinbutton',{name:'ตำแหน่ง X'});
  const originalX=await locationX.inputValue();
  await page.mouse.move(chosen.x,chosen.y);
  await page.mouse.down();
  await page.mouse.move(chosen.x+23,chosen.y+10,{steps:5});
  await page.mouse.up();
  await expect(locationX).not.toHaveValue(originalX);
  await page.getByRole('spinbutton',{name:'หมุน',exact:true}).fill('45');
  await page.getByRole('spinbutton',{name:'หมุน',exact:true}).press('Enter');
  await expect(page.getByRole('spinbutton',{name:'หมุน',exact:true})).toHaveValue('45');
  const x=page.getByRole('spinbutton',{name:'ตำแหน่ง X'});
  const offset=+(await x.inputValue())+24;
  await x.fill(String(offset.toFixed(2)));await x.press('Enter');
  await expect(x).toHaveValue(String(+offset.toFixed(2)));
  await page.getByRole('button',{name:'ทำสำเนา'}).click();
  await expect(page.getByText('ชั้นออกแบบ ·',{exact:false})).toBeVisible();
  await page.getByRole('button',{name:'Before',exact:true}).click();
  await expect(page.getByText('กำลังดูข้อมูลต้นฉบับ')).toBeVisible();
  await page.getByRole('button',{name:'After',exact:true}).click();

  await toolbar(page,'อาคาร').click();
  await click(-90,50);
  await expect(page.getByRole('heading',{name:'อาคารใหม่'})).toBeVisible();
  await page.getByRole('spinbutton',{name:'ความสูง',exact:true}).fill('18');
  await page.getByRole('spinbutton',{name:'ความสูง',exact:true}).press('Enter');
  await expect(page.getByRole('spinbutton',{name:'ความสูง',exact:true})).toHaveValue('18');
  await page.getByRole('button',{name:'ลบ',exact:true}).click();
  await page.getByRole('button',{name:'เลิกทำ',exact:true}).click();
  await page.getByRole('button',{name:'ทำซ้ำ',exact:true}).click();
  await page.getByRole('button',{name:'เลิกทำ',exact:true}).click();
  await page.getByRole('button',{name:'บันทึก',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'บันทึกโปรเจกต์ในเครื่องแล้ว'})).toBeVisible();
  await page.reload();
  await ready(page);
  await expect(page.locator('.status-data')).toContainText('3 รายการแก้ไข');
  await page.getByRole('button',{name:'ไฟล์โปรเจกต์'}).click();
  const [exported]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'ส่งออก Project JSON'}).click()]);
  const exportPath=await exported.path();
  if(!exportPath)throw new Error('Missing export');
  await page.getByRole('button',{name:'ไฟล์โปรเจกต์'}).click();
  await page.getByRole('button',{name:'รีเซ็ตการแก้ไข'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'รีเซ็ต',exact:true}).click();
  await expect(page.locator('.status-data')).toContainText('ผังต้นฉบับ');
  await page.locator('input[type=file]').setInputFiles(exportPath);
  await expect(page.locator('.status-data')).toContainText('3 รายการแก้ไข');
  expect(errors).toEqual([]);
});

test('builds a road, changes terrain and switches camera views',async({page})=>{
  await page.goto('/');
  await ready(page);
  await zoomTown(page);
  const {click,box}=await surface(page);
  await toolbar(page,'ถนน').click();
  await click(-162,40);await click(-105,44);
  await page.getByRole('button',{name:'สร้างถนน',exact:true}).click();
  await expect(page.getByRole('heading',{name:'ถนนใหม่'})).toBeVisible();
  await page.getByRole('spinbutton',{name:'ความกว้าง',exact:true}).fill('12');
  await page.getByRole('spinbutton',{name:'ความกว้าง',exact:true}).press('Enter');
  await expect(page.getByRole('spinbutton',{name:'ความกว้าง',exact:true})).toHaveValue('12');
  await toolbar(page,'ภูมิประเทศ').click();
  await page.mouse.move(box.x+box.width/2-20,box.y+box.height/2+65);
  const elevation=page.locator('.statusbar span').last();
  await expect(elevation).toContainText('สูง');
  const previous=await elevation.textContent();
  await click(-20,65);
  await page.mouse.move(box.x+box.width/2-19,box.y+box.height/2+65);
  await expect(elevation).not.toHaveText(previous!);
  await page.getByRole('button',{name:'2D',exact:true}).click();
  await expect(page.getByRole('button',{name:'2D',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'กลับภาพรวมเทศบาล'}).click();
  await expect(page.getByRole('status',{name:'',exact:true}).filter({hasText:'ภาพรวมเทศบาล'})).toBeAttached();
  await page.getByRole('button',{name:'3D',exact:true}).click();
});

test('handles a source fetch failure and can retry',async({page})=>{
  await page.route('**/municipality/manifest.json',r=>r.fulfill({status:503}));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'โหลดข้อมูลภูมิศาสตร์ไม่สำเร็จ'})).toBeVisible();
  await page.unroute('**/municipality/manifest.json');
  await page.getByRole('button',{name:'ลองอีกครั้ง'}).click();
  await ready(page);
});

test('renders the Thai editing controls at touch viewport width',async({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const page=await context.newPage();
  await page.goto('http://127.0.0.1:4173/');
  await ready(page);
  await toolbar(page,'จัดการน้ำ').tap();
  await expect(page.getByRole('button',{name:'ขุดคลอง',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await context.close();
});
