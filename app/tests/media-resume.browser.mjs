// CHROME_PATH can point at any local Chromium executable.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../server/index.mjs';

const chromePath = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
const dir = await mkdtemp(join(tmpdir(), 'podbud-resume-'));
const app = createApplication({dataDir:dir,background:false});
const length = 120, ids = ['first','second'];
const title = id => id === 'first' ? 'First episode' : 'Second episode';
app.store.ingest({id:'demo',url:'https://feed.example.net/episodes',title:'Resume test',description:'',image:'',episodes:ids.map(id=>({
  id,title:title(id),description:'',image:'',audio:'http://media.example.net/'+id+'.wav',audioType:'audio/wav',duration:length,published:id==='second'?'2026-02-01T00:00:00Z':'2026-01-01T00:00:00Z'
}))});
const wave=Buffer.alloc(44+length*16000);
wave.write('RIFF'); wave.writeUInt32LE(wave.length-8,4); wave.write('WAVEfmt ',8);
wave.writeUInt32LE(16,16); wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22);
wave.writeUInt32LE(8000,24); wave.writeUInt32LE(16000,28); wave.writeUInt16LE(2,32); wave.writeUInt16LE(16,34);
wave.write('data',36); wave.writeUInt32LE(wave.length-44,40);
// Keep the app, SQLite, sync API, and browser media element real. Substitute the
// publisher's audio at the HTTP boundary so the test is repeatable and offline.
const [handle]=app.server.listeners('request');
let serverReachable=true, failedSyncs=0, finishTransfer=null;
app.server.off('request',handle).on('request',(req,res)=>{
  if(!serverReachable&&req.url.startsWith('/api/')){
    if(req.url==='/api/actions')failedSyncs++;
    req.resume();res.writeHead(503,{'Content-Type':'application/json'});res.end('{"error":"fixture server unavailable"}');return;
  }
  if(!ids.some(id=>req.url==='/api/media/'+id)){handle(req,res);return}
  const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
  const start=match?Number(match[1]):0, end=match?.[2]?Math.min(Number(match[2]),wave.length-1):wave.length-1;
  if(start>end){res.writeHead(416,{'Content-Range':`bytes */${wave.length}`});res.end();return}
  res.writeHead(match?206:200,{'Content-Type':'audio/wav','Accept-Ranges':'bytes','Content-Length':end-start+1,...(match?{'Content-Range':`bytes ${start}-${end}/${wave.length}`}:{})});
  if(req.method==='GET'&&!match&&req.url==='/api/media/first'){
    res.write(wave.subarray(0,320_000));
    finishTransfer=()=>res.end(wave.subarray(320_000));
    res.on('close',()=>{finishTransfer=null});
  }else res.end(req.method==='HEAD'?undefined:wave.subarray(start,end+1));
});
let chrome;
try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${app.server.address().port}`;
  async function clientB(actions){
    const response=await fetch(origin+'/api/actions',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({actions})});
    assert.equal(response.status,200,await response.text());
  }
  await clientB([{type:'current',id:'first'},{type:'pin',id:'demo',value:true}]);
  chrome=spawn(chromePath,['--headless=new','--remote-debugging-pipe','--no-first-run','--disable-background-networking','--autoplay-policy=no-user-gesture-required',`--user-data-dir=${join(dir,'chrome')}`,'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  await once(chrome,'spawn');
  const waiting=new Map();let seq=0, buf='', sessionId;
  function fail(error){for(const callback of waiting.values())callback.reject(error);waiting.clear()}
  chrome.on('exit',()=>fail(new Error('Chrome exited')));
  chrome.stdio[3].on('error',fail);
  chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{
    const messages=(buf+chunk).split('\0');buf=messages.pop();
    for(const text of messages){if(!text)continue;const msg=JSON.parse(text), callback=waiting.get(msg.id);if(!callback)continue;
      waiting.delete(msg.id);if(msg.error)callback.reject(new Error(msg.error.message));else callback.resolve(msg.result);
    }
  });
  function cdp(method,params={}){
    const id=++seq;
    return new Promise((resolve,reject)=>{
      const limit=setTimeout(()=>{waiting.delete(id);reject(new Error(`Chrome timeout: ${method}`))},14000);
      waiting.set(id,{resolve:r=>{clearTimeout(limit);resolve(r)},reject:e=>{clearTimeout(limit);reject(e)}});
      chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
    });
  }
  const {targetId}=await cdp('Target.createTarget',{url:'about:blank'});
  ({sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true}));
  const evaluate=async expression=>{
    const result=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
    return result.result.value;
  };
  async function waitFor(condition,label){
    await evaluate(`(async()=>{const deadline=Date.now()+10000;while(Date.now()<deadline){if(${condition})return;await new Promise(r=>setTimeout(r,25))}throw Error(${JSON.stringify(label)})})()`);
  }
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const handlers=new Map(),session=navigator.mediaSession;
    const register=session.setActionHandler.bind(session);
    session.setActionHandler=(name,action)=>{register(name,action);handlers.set(name,action)};
    window.systemPlay=()=>handlers.get('play')();
    // Exercise our handling with deterministic prompt outcomes, not browser UI.
    window.addEventListener('beforeinstallprompt',event=>{
      if(event.isTrusted){event.preventDefault();event.stopImmediatePropagation()}
    },true);
  }`});
  await cdp('Page.navigate',{url:origin});
  const audio=`document.querySelector('audio')`;
  await waitFor(`document.querySelector('[data-action="toggle"]:enabled')&&typeof window.systemPlay==='function'`,'initial layout, episode and Media Session observer');
  await evaluate(`document.querySelector('[data-action="toggle"]').click()`);
  await waitFor(`!${audio}.paused&&${audio}.currentTime>0`,'initial audio started');

  for(const [id,position] of [['first',70],['second',80]]){
    await evaluate(`${audio}.pause()`);
    await waitFor(`JSON.parse(localStorage.getItem('podbud.actions')||'[]').length===0`,'client A flushed paused progress');
    await clientB([{type:'current',id},{type:'progress',id,position,duration:length,played:false,updatedAt:Date.now()}]);
    await evaluate(`window.dispatchEvent(new Event('online'))`);
    const expected=`1:${String(position-60).padStart(2,'0')}`;
    await waitFor(`document.querySelector('[data-bind="position"]').textContent===${JSON.stringify(expected)}&&${audio}.paused`,'client A received client B’s position without autoplay');
    // Dispatch the registered system Play callback, not the in-app button.
    const metadata=await evaluate(`navigator.mediaSession.metadata?.title`);
    await evaluate(`window.systemPlay()`);
    await waitFor(`!${audio}.paused&&${audio}.currentSrc.endsWith('/${id}')&&${audio}.currentTime>=${position-10}&&${audio}.currentTime<${position}`,'system Play resumes the synced episode near its saved position');
    assert.equal(metadata,title(id));
    console.log(`System Play: resumed ${id === 'first' ? 'same episode at newer progress' : 'new episode with updated metadata'}`);
  }
  await evaluate(`document.querySelector('[data-view="settings"]').click();document.querySelector('[data-view="appearance"]').click()`);
  for(const [layout,skin] of [['receiver','rx'],['index','ix-page'],['sleeve','sl-body'],['edition','ed-body']]){
    await evaluate(`document.querySelector('[data-layout="${layout}"]').click()`);
    await waitFor(`document.body.classList.contains('${skin}')&&[...document.querySelectorAll('#layout svg>image[href="/app/icon.svg"]')].some(mark=>mark.getBoundingClientRect().width>0)&&!${audio}.paused`, `Knot visible and playback still running in ${layout}`);
  }
  const icons=await evaluate(`(async()=>{
    const manifest=await fetch(document.querySelector('[rel="manifest"]').href).then(r=>r.json());
    const links=[document.querySelector('[rel="apple-touch-icon"]').href,...manifest.icons.map(icon=>icon.src),document.querySelector('[rel="icon"]').href];
    return await Promise.all(links.map(async src=>{const img=new Image();img.src=src;await img.decode();return img.naturalWidth}));
  })()`);
  assert.deepEqual(icons,[180,192,512,512,512]);
  console.log('Knot visible in all four layouts; Home Screen, manifest, and favicon images decode at their declared sizes');
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await click('[data-close]');
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  await waitFor(`matchMedia('(max-width:719px)').matches&&document.querySelector('.app-tabs').getBoundingClientRect().height>0`,'One-tap mobile dock');
  const size=width=>cdp('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
  for(const [layout,skin] of [['receiver','rx'],['index','ix-page'],['sleeve','sl-body'],['edition','ed-body']]){
    const settings=await evaluate(`([...document.querySelectorAll('#layout [data-view="settings"]')].some(b=>b.getBoundingClientRect().width>0))`);
    assert.ok(settings,'Settings is accessible on Home');
    await evaluate(`[...document.querySelectorAll('#layout [data-view="settings"]')].find(b=>b.getBoundingClientRect().width>0).click()`);
    await click('dialog [data-view="appearance"]');await click(`dialog [data-layout="${layout}"]`);
    await waitFor(`document.body.classList.contains('${skin}')`,`${layout} applied on mobile`);
    await click('[data-tab="home"]');
    for(const width of [320,390,430]){
      await size(width);
      await waitFor(`innerWidth===${width}&&[...document.querySelectorAll('.app-tabs button')].every(b=>b.getBoundingClientRect().width>=44 && b.getBoundingClientRect().height>=44)`,'Dock has reachable touch targets');
    }
  }
  await size(390);
  await click('#layout [data-view="settings"]');
  const spoof=(key,value)=>evaluate(`void Object.defineProperty(navigator,${JSON.stringify(key)},{value:${JSON.stringify(value)},configurable:true})`);
  const installCheck=async pattern=>{
    await click('dialog [data-install]');
    assert.equal(await evaluate(`document.querySelector('#panel-title').textContent`),'Install Podbud');
    assert.match(await evaluate(`document.querySelector('dialog .pb-body').textContent`),pattern);
    await click('dialog [data-panel-back]');
  };
  await spoof('userAgent','iPhone');
  await installCheck(/Safari.*Share.*Add to Home Screen.*Open as Web App/);
  await spoof('standalone',true);
  await click('dialog [data-view="appearance"]');await click('dialog [data-panel-back]');
  assert.equal(await evaluate(`!!document.querySelector('dialog [data-install]')`),false);
  await evaluate('delete navigator.standalone');
  await click('dialog [data-view="appearance"]');await click('dialog [data-panel-back]');
  await spoof('userAgent','Android');
  await installCheck(/browser menu.*Install app.*Add to Home screen/);
  const queuePrompt=outcome=>evaluate(`(()=>{
    const event=new Event('beforeinstallprompt',{cancelable:true});
    event.userChoice=Promise.resolve({outcome:${JSON.stringify(outcome)}});
    event.prompt=()=>{window.prompted=(window.prompted||0)+1;return event.userChoice};
    window.dispatchEvent(event);return event.defaultPrevented;
  })()`);
  assert.ok(await queuePrompt('dismissed'));
  assert.equal(await evaluate('window.prompted'),undefined);
  await click('dialog [data-install]');
  await waitFor(`window.prompted===1&&document.querySelector('dialog [data-install]:enabled')`,'Prompt opens on tap and Settings remains after dismissal');
  await installCheck(/browser menu/);
  assert.ok(await queuePrompt('accepted'));
  await click('dialog [data-install]');
  await waitFor(`window.prompted===2&&document.querySelector('dialog [data-install]:enabled')`,'New browser prompt can be used after dismissal');
  await evaluate(`window.dispatchEvent(new Event('appinstalled'))`);
  assert.equal(await evaluate(`!!document.querySelector('dialog [data-install]')`),false);
  await evaluate('delete navigator.userAgent');
  await click('[data-tab="home"]');
  console.log('Install settings: iPhone and Android instructions, app-only prompt on tap, dismissal fallback, and hidden when installed');
  const capture=async name=>{
    const prefix=process.env.PODBUD_SCREENSHOT_PREFIX;if(!prefix)return;
    const {data}=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`${prefix}-${name}.png`,Buffer.from(data,'base64'));
  };
  await capture('home');
  await click('#layout .ed-story [data-show="demo"]');
  await waitFor(`document.querySelector('#panel-title').textContent==='Resume test'`,'Pinned show opens its episode list');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('dialog .app-slide [data-detail]')].map(x=>x.dataset.detail)`),['second','first']);
  assert.equal(await evaluate(`document.querySelector('dialog [data-filter="all"]').getAttribute('aria-pressed')`),'true');
  await capture('show');

  async function swipe(id,dx,dy=0){
    const {x,y}=await evaluate(`(()=>{const el=document.querySelector('dialog .app-slide [data-detail="${id}"]');el.scrollIntoView({block:'center',behavior:'instant'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(const fraction of [.2,.45,.75,1])await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*fraction,y:y+dy*fraction}]});
    await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  await swipe('first',0,-44);
  assert.equal(await evaluate(`document.querySelectorAll('dialog .app-reveal:not([inert])').length`),0);
  await swipe('second',97);
  await waitFor(`document.querySelector('dialog .app-reveal-start:not([inert]) [data-queue="second"]')`,'Right swipe reveals queue');
  assert.equal(app.store.state().queue.includes('second'),false);
  await click('dialog .app-reveal-start:not([inert]) [data-queue="second"]');
  await waitFor(`JSON.parse(localStorage.getItem('podbud.actions')||'[]').length===0`,'Queue write arrives');
  assert.ok(app.store.state().queue.includes('second'));
  await swipe('first',-115);
  await waitFor(`document.querySelector('dialog .app-reveal-end:not([inert]) [data-save="first"]')`,'Left swipe reveals download and played');
  await waitFor(`(()=>{const a=document.querySelector('dialog .app-reveal-end:not([inert])'), r=a.getBoundingClientRect(), b=document.elementFromPoint(r.left+10,r.top+r.height/2);return a.contains(b)})()`,'Swiped actions are tappable');
  await capture('swipe');
  assert.ok(await evaluate(`document.querySelector('dialog .app-reveal-end:not([inert]) [data-played="first"]')?.textContent.includes('Mark played')`));
  assert.equal(finishTransfer,null);
  await click('dialog .app-reveal-end:not([inert]) [data-save="first"]');
  const inProgress=`document.querySelector('dialog [data-transfer-progress]')?.value>0&&document.querySelector('dialog [data-transfer-progress]')?.value<100`;
  await waitFor(inProgress,'Download shows real percent on show list');
  await click('[data-tab="downloads"]');
  await waitFor(inProgress,'Same transfer visible after switching tabs');
  assert.equal(await evaluate(`document.querySelector('.app-tabs [aria-current="page"]').dataset.tab`),'downloads');
  assert.equal(await evaluate(`document.querySelector('.app-mini').hidden`),false);
  await capture('download');
  await click('dialog .app-transfer [data-save="first"]');
  await waitFor(`!document.querySelector('dialog [data-transfer-progress]')`,'Download cancels');
  assert.deepEqual(await evaluate(`caches.open('podbud-audio-v1').then(c=>c.keys()).then(x=>x.map(r=>r.url))`),[]);

  await click('[data-tab="home"]');
  await click('#layout .ed-story [data-show="demo"]');
  await click('dialog [data-episode-menu="first"]');
  assert.ok(await evaluate(`document.querySelector('dialog .pb-tools [data-queue="first"]')`));
  await click('dialog [data-panel-back]');
  await waitFor(`document.querySelector('#panel-title').textContent==='Resume test'`,'Back returns to the show list');
  await click('dialog [data-episode-menu="first"]');
  await click('dialog .pb-tools [data-save="first"]');
  await waitFor(inProgress,'Actions button downloads without swiping');
  finishTransfer();
  await click('[data-tab="downloads"]');
  await waitFor(`document.querySelector('dialog .app-slide [data-play="first"]')`,'Downloaded episode listed');
  await waitFor(`!!navigator.serviceWorker.controller`,'Offline shell ready');
  console.log('Mobile: direct dock, pinned newest-first browse, native touch gestures reveal actions, accessible menu, transfer progress and cancellation');

  await evaluate(`${audio}.pause()`);
  await waitFor(`JSON.parse(localStorage.getItem('podbud.actions')||'[]').length===0`,'Drain online actions before offline test');
  await cdp('Network.enable');
  const network=offline=>cdp('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  serverReachable=false;await network(true);
  await cdp('Page.navigate',{url:'about:blank'});
  await cdp('Page.navigate',{url:origin});
  await waitFor(`!navigator.onLine&&document.querySelector('.app-tabs')?.getBoundingClientRect().height>0`,'Offline reopen renders cached home');
  await click('[data-tab="downloads"]');
  await waitFor(`document.querySelector('dialog .app-slide [data-play="first"]')`,'Downloads is one tap from offline Home');
  await click('dialog .app-slide [data-play="first"]');
  await waitFor(`!${audio}.paused&&${audio}.currentSrc.includes('/offline-audio/first')&&${audio}.currentTime>0`,'Saved audio plays offline after reopen');
  await click('.app-mini-main');
  await evaluate(`(()=>{const slider=document.querySelector('dialog input[data-seek]');slider.value='90';slider.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitFor(`!${audio}.seeking&&${audio}.currentTime>=90`,'Saved audio seeks to 90 seconds offline');
  await evaluate(`${audio}.pause()`);
  assert.notEqual(app.store.state().currentId,'first');
  assert.ok(app.store.state().progress.first.position<90);
  await network(false);
  const deadline=Date.now()+4000;
  while(!failedSyncs&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
  assert.ok(failedSyncs,'Client attempted progress sync while server was still unreachable');
  assert.ok(await evaluate(`JSON.parse(localStorage.getItem('podbud.actions')||'[]').some(a=>a.type==='progress'&&a.id==='first'&&a.position>=90)`));
  serverReachable=true;
  const retry=Date.now()+18_000;
  while((app.store.state().progress.first.position<90||app.store.state().currentId!=='first')&&Date.now()<retry)await new Promise(r=>setTimeout(r,100));
  assert.ok(app.store.state().progress.first.position>=90,'Offline position uploaded after server connectivity returned');
  assert.equal(app.store.state().currentId,'first');
  console.log('Offline: reopened to one-tap Downloads, played and sought cached audio, retained progress while server was unavailable, synced automatically after recovery');
} finally {
  if(chrome&&chrome.exitCode===null&&chrome.pid){const stopped=once(chrome,'exit');chrome.kill();await stopped}
  await app.close();
  await rm(dir,{recursive:true,force:true});
}
