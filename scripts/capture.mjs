import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

const browser=await chromium.launch({channel:'msedge',args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
try {
  await mkdir('evidence',{recursive:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
  const chunkRequests=new Set();
  page.on('response',response=>{
    if(response.ok()&&response.url().includes('/municipality/chunks/')) chunkRequests.add(response.url());
  });
  page.on('pageerror',error=>console.error(error));
  const firstChunk=page.waitForResponse(response=>response.ok()&&response.url().includes('/municipality/chunks/'),{timeout:15000});
  await page.goto('http://127.0.0.1:4173/');
  await page.getByText('โลก 3D พร้อมใช้งาน',{exact:true}).waitFor();
  await firstChunk;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.screenshot({path:'evidence/municipality-town.png',animations:'disabled',timeout:20000});
  console.log('Town chunks requested:',chunkRequests.size);
  await page.getByRole('button',{name:'กลับภาพรวมเทศบาล'}).click();
  await page.getByText(/ระยะกล้อง [3-9],/).waitFor();
  await page.screenshot({path:'evidence/municipality-overview.png',animations:'disabled',timeout:20000});
  const mobile=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,hasTouch:true,isMobile:true});
  const mobileChunk=mobile.waitForResponse(response=>response.ok()&&response.url().includes('/municipality/chunks/'),{timeout:15000});
  await mobile.goto('http://127.0.0.1:4173/');
  await mobile.getByText('โลก 3D พร้อมใช้งาน',{exact:true}).waitFor();
  await mobileChunk;
  await mobile.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await mobile.screenshot({path:'evidence/municipality-touch.png',animations:'disabled',timeout:20000});
} finally {
  await browser.close();
}
