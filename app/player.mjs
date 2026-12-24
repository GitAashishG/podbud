import {design,layouts,pinnedSlot} from './layouts.mjs';
import {icon} from './icons.mjs';
import {initOffline,listSaved,saveEpisode,removeEpisode,offlineURL} from './offline.mjs';
import {bindEpisodeSwipes} from './swipe.mjs';

const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>r.querySelectorAll(s);
const root=$('#layout'), style=$('#layout-style'), audio=$('#audio'), sheet=$('dialog'), status=$('#status'), dock=$('.app-dock');
const handheld=matchMedia('(max-width: 719px)');
const standalone=matchMedia('(display-mode: standalone)');
let installPrompt=null, installed=false;
const isInstalled=()=>installed||standalone.matches||navigator.standalone===true;
function installationGuide(){
  const ua=navigator.userAgent;
  if(/iPhone|iPad|iPod/i.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)){
    return '<ol><li>Open this page in Safari and tap <strong>Share</strong>.</li><li>Choose <strong>Add to Home Screen</strong>.</li><li>Turn on <strong>Open as Web App</strong> if offered, then tap <strong>Add</strong>.</li></ol>';
  }
  if(/Android/i.test(ua))return '<p>Open your browser menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>, then follow the prompts.</p>';
  return '<p>Look for an install icon in the address bar, or open your browser menu and choose <strong>Install Podbud</strong> if offered.</p>';
}
const destinations=[['home','Home','home'],['library','Library','library'],['queue','Up Next','queue'],['downloads','Downloads','download']];
const stack=[];
let top='home';
const esc=t=>String(t??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function get(key,otherwise){try{return JSON.parse(localStorage.getItem('podbud.'+key))??otherwise}catch{return otherwise}}
function put(key,value){try{localStorage.setItem('podbud.'+key,JSON.stringify(value))}catch{}}
const blank={feeds:[],episodes:[],queue:[],favorites:[],currentId:null,progress:{},settings:{speed:1.3,back:30,forward:30,cleanup:false}};
let remote=get('snapshot',blank), state=remote, pending=get('actions',[]), episodes=new Map(), feeds=new Map();
let activeLayout='', pinned, layoutChange=0, pinnedKey='', saved=new Set(), activeDownload=null;
const removing=new Set();
let view='', detailId='', feedId='', filter='all', episodeLimit=40, query='', feedDraft='', results=[], busy='', panelError='', syncedAt=0;
let transferIssue=null, savedReady=false, transferFrame=0;
let trackId=null, source='', sourceReady=false, sourceCheckpoint=0, starting=0, seekOnLoad=0, duration=0, sleep=0, lastSaved=0, lastStamp=0, toastTimer, syncTimer, inFlight=false;
const paused=()=>audio.paused||audio.ended;
const episode=id=>episodes.get(id), current=()=>episode(trackId||state.currentId);
const clock=n=>{n=Math.max(0,Math.floor(n||0));return `${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`};
const image=url=>{try{const u=new URL(url);if(u.protocol==='https:'&&!u.username&&!u.password)return u.href}catch{}return '/app/icon.svg'};
const relay=id=>'/api/media/'+encodeURIComponent(id);
const direct=e=>typeof e.audio==='string'&&e.audio.startsWith('https://')?e.audio:relay(e.id);
function note(message){status.textContent=message;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{status.textContent=''},2600)}
function deferSync(){clearTimeout(syncTimer);syncTimer=setTimeout(()=>void sync(),250)}

function project(){
  state={...remote,settings:{...remote.settings},progress:{...remote.progress},feeds:remote.feeds.slice()};
  for(const a of pending){switch(a.type){
    case 'current':if(a.updatedAt>=(state.currentUpdatedAt||0)){state.currentId=a.id;state.currentUpdatedAt=a.updatedAt}break;
    case 'progress':if(a.updatedAt>(state.progress[a.id]?.updatedAt||0))state.progress[a.id]=a;break;
    case 'enqueue':if(!state.queue.includes(a.id))state.queue=[...state.queue,a.id];break;
    case 'dequeue':state.queue=state.queue.filter(id=>id!==a.id);break;
    case 'queueOrder':state.queue=[...a.ids.filter(id=>state.queue.includes(id)),...state.queue.filter(id=>!a.ids.includes(id))];break;
    case 'favorite':state.favorites=a.value?[...new Set([...state.favorites,a.id])]:state.favorites.filter(id=>id!==a.id);break;
    case 'settings':Object.assign(state.settings,a.value);break;
    case 'pin':state.feeds=state.feeds.map(f=>f.id===a.id?{...f,pinned:a.value}:f);break;
    case 'followState':if(!a.value)state.feeds=state.feeds.filter(f=>f.id!==a.id);break;
  }}
  episodes=new Map(state.episodes.map(e=>[e.id,e]));feeds=new Map(state.feeds.map(f=>[f.id,f]));
}
function change(...actions){
  for(const a of actions){
    if(a.type==='progress'&&pending.at(-1)?.type==='progress'&&pending.at(-1).id===a.id&&!inFlight)pending[pending.length-1]=a;
    else pending.push(a);
  }
  put('actions',pending);project();drawHome();deferSync();
}
async function request(path,body,options={}){
  const response=await fetch('/api/'+path,body===undefined?{cache:'no-store',...options}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),...options});
  if(!response.ok){let detail;try{detail=(await response.json()).error}catch{}const e=new Error(detail||`Podbud returned HTTP ${response.status}`);e.status=response.status;throw e}
  return response.json();
}
function useState(data){
  const previous=current()?.id;
  remote=data;put('snapshot',remote);project();syncedAt=Date.now();
  if(trackId&&!starting&&paused()&&(state.currentId!==trackId||(state.progress[trackId]?.updatedAt||0)>sourceCheckpoint)){
    trackId=null;sourceReady=false;audio.removeAttribute('src');audio.load();
  }
  const next=current();
  if(previous!==next?.id)updateMediaMetadata(next);
  if(!trackId)updateMediaPosition();
  if(view==='player'&&previous!==next?.id)drawPanel();
  drawHome();cleanupPlayedDownloads();
}
function cleanupPlayedDownloads(){
  if(!state.settings.cleanup)return;
  for(const id of saved){
    if(!state.progress[id]?.played||removing.has(id)||(trackId===id&&!paused()))continue;
    removing.add(id);
    void removeEpisode(id).then(()=>{saved.delete(id);if(['detail','downloads','player'].includes(view))drawPanel()}).catch(()=>note('Could not remove a played download')).finally(()=>removing.delete(id));
  }
}
async function sync(){
  if(inFlight||!navigator.onLine)return;
  inFlight=true;
  try{
    const batch=pending.slice(0,50), signal=AbortSignal.timeout(8000);
    if(batch.length){const data=await request('actions',{actions:batch},{signal});pending.splice(0,batch.length);put('actions',pending);useState(data);if(pending.length)deferSync()}
    else useState(await request('state',undefined,{signal}));
  }catch(e){if(e.status>=400&&e.status<500)note('Listening changes could not sync: '+e.message)}
  finally{inFlight=false}
}

function decorate(r){for(const x of $$('[data-icon]',r)){if(!x.firstElementChild)x.innerHTML=icon(x.dataset.icon)}}
const tool=(v,text)=>`<button class="pb-tool" data-view="${v}">${text}</button>`;
const clockInputs=()=>{
  const e=current(), p=e&&state.progress[e.id];const pos=e?(trackId?sourceReady?audio.currentTime:seekOnLoad:p?.position||0):0;
  const len=trackId?duration:e?(p?.duration||e.duration):0;
  for(const n of $$('[data-bind="position"]'))n.textContent=clock(pos);
  for(const n of $$('[data-bind="remaining"]'))n.textContent=len?`${Math.ceil(Math.max(0,len-pos)/60)} min left`:'';
  for(const n of $$('[data-bind="progress"],[data-seek]')){n.max=len||1;n.value=pos;if(n.matches('[data-seek]')){n.disabled=!len;n.setAttribute('aria-valuetext',clock(pos))}}
};
function buildDock(){
  dock.innerHTML=`<div class="app-mini" hidden><button class="app-mini-main" data-view="player" aria-label="Open Now Playing"><img data-bind="cover" alt=""><span class="app-mini-copy"><strong data-bind="title"></strong><small data-bind="show"></small></span></button><button data-action="toggle" aria-label="Play"><span data-bind="playIcon" aria-hidden="true"></span></button><button data-action="forward" aria-label="Skip ahead">${icon('forward')}</button><progress data-bind="progress" aria-label="Episode progress" max="1" value="0"></progress></div><nav class="app-tabs" aria-label="Main navigation">${destinations.map(([id,label,glyph])=>`<button data-tab="${id}"><span class="icon">${icon(glyph)}${id==='downloads'?'<span class="app-tab-dot" aria-hidden="true" hidden></span>':''}</span><span>${label}</span></button>`).join('')}</nav>`;
  dock.hidden=false;
}
function drawDock(){
  const mobilePanel=handheld.matches&&sheet.open;
  const mini=mobilePanel&&view!=='player'&&Boolean(current());
  document.body.toggleAttribute('data-panel',mobilePanel);
  document.body.toggleAttribute('data-mini',mini);
  root.inert=mobilePanel;
  $('.app-mini',dock).hidden=!mini;
  for(const tab of $$('[data-tab]',dock)){
    if(tab.dataset.tab===top)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  }
  $('.app-tab-dot',dock).hidden=!activeDownload;
  $('[data-tab="downloads"]',dock).setAttribute('aria-label',activeDownload?'Downloads, download in progress':'Downloads');
}
function drawTransport(){
  const e=current(), playing=!paused(), pos=trackId?(sourceReady?audio.currentTime:seekOnLoad):state.progress[e?.id]?.position;
  for(const [key,value] of Object.entries({title:e?.title||'',show:e?.show||'',speed:state.settings.speed+'×',queueCount:state.queue.length,playLabel:playing?'Pause':pos?'Resume':'Play'}))for(const n of $$(`[data-bind="${key}"]`))if(n.textContent!==String(value))n.textContent=value;
  for(const n of $$('[data-bind="cover"]')){const url=image(e?.image);if(n.getAttribute('src')!==url)n.src=url}
  for(const n of $$('[data-bind="playIcon"]'))if(n.dataset.playing!==String(playing)){n.innerHTML=icon(playing?'pause':'play');n.dataset.playing=playing}
  for(const b of $$('[data-action="toggle"]')){b.disabled=!e;b.setAttribute('aria-pressed',String(playing));b.setAttribute('aria-label',(playing?'Pause ':pos?'Resume ':'Play ')+(e?.title||'episode'))}
  for(const b of $$('[data-action="back"],[data-action="forward"]'))b.setAttribute('aria-label',`Skip ${b.dataset.action==='back'?'back':'ahead'} ${state.settings[b.dataset.action]} seconds`);
  clockInputs();drawDock();
}
function drawHome(){
  if(!activeLayout)return;
  const e=current(), empty=$('.app-empty',root), hasShows=state.feeds.length>0;
  empty.hidden=!!e;$('[data-player-slot]',root).hidden=!e;
  if(!e&&empty.dataset.hasShows!==String(hasShows)){
    empty.dataset.hasShows=hasShows;
    empty.innerHTML=hasShows?'<h2>Pick your first episode.</h2><p>Play the latest from a pinned show or choose something from your library.</p><button data-view="library">Open library</button>':'<h2>Start with a show you love.</h2><p>Find a podcast or paste its RSS feed. Pin your regular shows to see their latest episodes here.</p><button data-view="search">Find a show</button>';
  }
  const latest=[];for(const f of state.feeds){if(f.pinned){const next=state.episodes.find(ep=>ep.feedId===f.id);if(next)latest.push(next)}}
  const key=latest.map(x=>x.id+':'+x.title+':'+x.image).join('|');if(pinnedKey!==key){pinnedKey=key;pinned(latest,image);decorate(root)}
  const queue=$('[data-list="queue"]',root);if(queue&&queue.dataset.listKey!==state.queue.join('|')){queue.dataset.listKey=state.queue.join('|');queue.innerHTML=episodeRows(state.queue.map(episode).filter(Boolean),'queue',false)}
  drawTransport();
}
async function selectLayout(id){
  if(id===activeLayout)return;
  const ticket=++layoutChange, next=await design(id);if(ticket!==layoutChange)return;
  const shell=next.shell;
  for(const mark of $$('.ed-mark, .rx-emblem, .ix-mark, .sl-brand svg',shell)){
    const tile=document.createElementNS(mark.namespaceURI,'image');
    tile.setAttribute('href','/app/icon.svg');
    tile.setAttribute('width','512');tile.setAttribute('height','512');
    mark.setAttribute('viewBox','0 0 512 512');mark.replaceChildren(tile);
  }
  for(const n of $$('a[href="../index.html"], [data-view="effects"]',shell))n.remove();
  const settings=$('[data-view="settings"]',shell), downloads=document.createElement('button');
  if(id==='index'){
    const tools=document.createElement('div');tools.className='app-index-tools';
    tools.append(...['search','settings'].map(name=>{
      const button=document.createElement('button');button.dataset.view=name;
      button.setAttribute('aria-label',name==='search'?'Find a show':'Settings');button.innerHTML=icon(name);return button;
    }));
    $('.ix-head',shell).append(tools);
  }
  downloads.className='app-desktop-downloads';downloads.dataset.view='downloads';downloads.setAttribute('aria-label','Downloads');
  downloads.innerHTML=`<span>${icon('download')}</span>`;settings.before(downloads);
  const slot=$('[data-player-slot]',shell), empty=document.createElement('section');
  empty.className='app-empty';if(id==='index')empty.style.gridArea='player';
  slot.before(empty);pinned=pinnedSlot(shell,id);pinnedKey=null;
  style.textContent=next.css;document.body.className=next.className;root.replaceChildren(shell);decorate(root);
  activeLayout=id;put('layout',id);drawHome();
}

function savePosition(finished=false){
  if(!trackId||!sourceReady||!Number.isFinite(audio.currentTime))return;
  const now=Date.now();lastSaved=now;lastStamp=Math.max(now,lastStamp+1);sourceCheckpoint=lastStamp;
  const position=audio.currentTime, played=finished||Boolean(state.progress[trackId]?.played);
  change({type:'progress',id:trackId,position,duration:duration||0,played,updatedAt:lastStamp});
}
function updateMediaMetadata(e){
  if(navigator.mediaSession&&window.MediaMetadata)navigator.mediaSession.metadata=e?new MediaMetadata({title:e.title,artist:e.show,artwork:[{src:new URL(image(e.image),location.href).href}]}):null;
}
function updateMediaPosition(){
  const session=navigator.mediaSession;
  if(!session?.setPositionState)return;
  const e=current(), progress=e&&state.progress[e.id];
  const length=sourceReady?duration:progress?.duration||e?.duration;
  const position=sourceReady?audio.currentTime:progress?.position||0;
  try{session.setPositionState(length?{duration:length,position:Math.min(position,length),playbackRate:state.settings.speed}:undefined)}catch{}
}
function registerMediaActions(){
  if(!navigator.mediaSession)return;
  for(const [key,fn] of Object.entries({play:()=>void start(current()?.id),pause:()=>audio.pause(),seekbackward:d=>jump(-(d.seekOffset||state.settings.back)),seekforward:d=>jump(d.seekOffset||state.settings.forward),seekto:d=>seek(d.seekTime),nexttrack:()=>advance()})){
    try{navigator.mediaSession.setActionHandler(key,fn)}catch{}
  }
}
function setSource(e,url,position){
  source=url;seekOnLoad=position;sourceReady=false;duration=state.progress[e.id]?.duration||e.duration;audio.src=url;audio.playbackRate=state.settings.speed;
}
async function start(id,{advanceFromEnd=false}={}){
  const e=episode(id);if(!e)return;
  starting++;
  if(trackId!==id){
    savePosition();trackId=id;
    const prior=state.progress[id], length=prior?.duration||e.duration, pos=prior?.position||0;
    sourceCheckpoint=prior?.updatedAt||0;
    const resume=length&&pos>=length-1?0:advanceFromEnd?pos:Math.max(0,pos-10);
    setSource(e,saved.has(id)?offlineURL(id):direct(e),resume);updateMediaMetadata(e);
  }else if(audio.ended)seek(0);
  const play=audio.play();drawTransport();
  try{await play;if(trackId===id){change({type:'current',id,updatedAt:Date.now()},{type:'dequeue',id});drawPanel()}}
  catch(err){if(trackId===id&&err.name!=='AbortError'&&err.name!=='NotSupportedError')note('Could not start playback. Tap Play to try again.')}
  finally{starting--}
}
function seek(n){if(!trackId||!duration||!Number.isFinite(n))return;const p=Math.min(duration,Math.max(0,n));if(sourceReady){audio.currentTime=p;savePosition()}else seekOnLoad=p;clockInputs()}
function jump(delta){seek((sourceReady?audio.currentTime:seekOnLoad)+delta)}
function advance(){const next=state.queue.find(id=>id!==trackId&&episode(id));if(next)void start(next,{advanceFromEnd:true});else{audio.pause();drawTransport()}}
function toggle(){const e=current();if(!e)return;if(!paused())audio.pause();else void start(e.id)}
audio.addEventListener('loadedmetadata',()=>{
  sourceReady=true;if(Number.isFinite(audio.duration))duration=audio.duration;
  if(seekOnLoad&&duration)audio.currentTime=Math.min(duration,seekOnLoad);audio.playbackRate=state.settings.speed;drawTransport();
});
audio.addEventListener('durationchange',()=>{if(Number.isFinite(audio.duration)){duration=audio.duration;clockInputs()}});
audio.addEventListener('timeupdate',()=>{
  clockInputs();if(!paused()&&Date.now()-lastSaved>5000)savePosition();
  if(!paused()&&sleep>0&&Date.now()>=sleep){sleep=0;audio.pause();note('Sleep timer ended');drawPanel()}
  if(sourceReady)updateMediaPosition();
});
audio.addEventListener('play',()=>{if(navigator.mediaSession)navigator.mediaSession.playbackState='playing';drawTransport()});
audio.addEventListener('pause',()=>{if(navigator.mediaSession)navigator.mediaSession.playbackState='paused';savePosition();drawTransport()});
audio.addEventListener('ended',()=>{
  savePosition(true);
  cleanupPlayedDownloads();
  if(sleep===-1){sleep=0;drawTransport();drawPanel()}else advance();
});
audio.addEventListener('error',()=>{
  const e=episode(trackId);if(!e)return;
  if(source!==relay(e.id)&&navigator.onLine){const pos=sourceReady?audio.currentTime:seekOnLoad;setSource(e,relay(e.id),pos);audio.play().then(()=>{if(trackId===e.id)change({type:'current',id:e.id,updatedAt:Date.now()},{type:'dequeue',id:e.id})}).catch(()=>{});return}
  note(navigator.onLine?'This episode could not play. Try refreshing the show or another episode.':'This episode isn’t saved on this device. Connect or pick a download.');drawTransport();
});

const panes={player:'Now Playing',queue:'Up Next',library:'Library',show:'Show',detail:'Episode',actions:'Episode actions',search:'Find a show',settings:'Settings',install:'Install Podbud',appearance:'Appearance',speed:'Playback speed',sleep:'Sleep timer',downloads:'Downloads',favorites:'Favorites'};
const btn=(a,t,cls='pb-tool')=>`<button class="${cls}" ${a}>${t}</button>`;
const publishedDate=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'});
const downloadLabel=id=>activeDownload?.id===id?'Cancel download':saved.has(id)?'Remove download':'Download';
const playedLabel=id=>state.progress[id]?.played?'Mark unplayed':'Mark played';
function episodeRows(list,mode='browse',showTransfer=mode!=='downloads'){
  if(!list.length)return `<p class="pb-note">${mode==='queue'?'Your queue is empty. Add an episode from your library.':'No episodes here yet.'}</p>`;
  return list.map((e,i)=>{
    const id=esc(e.id), title=esc(e.title), playing=!paused()&&e.id===trackId;
    const date=mode==='show'&&Date.parse(e.published)>0?publishedDate.format(new Date(e.published)):e.show;
    const queued=state.queue.includes(e.id);
    const leading=queued?'Remove from queue':'Add to queue';
    const actions=mode==='queue'?`<button data-move="${id}" ${i?'':'disabled'} aria-label="Move ${title} earlier">${icon('up')}</button>`:'';
    return `<div class="app-episode"><div class="app-reveal app-reveal-start" aria-hidden="true" inert><button ${queued?'data-remove':'data-queue'}="${id}">${icon('queue')}<span>${leading}</span></button></div><div class="app-reveal app-reveal-end" aria-hidden="true" inert><button data-save="${id}">${icon('download')}<span>${downloadLabel(e.id)}</span></button><button data-played="${id}"><span>${playedLabel(e.id)}</span></button></div><div class="pb-row app-slide"><img class="app-cover" loading="lazy" src="${esc(image(e.image))}" alt=""><button class="pb-title" data-detail="${id}"><strong>${title}</strong><small>${esc(date)}${e.duration?' / '+Math.ceil(e.duration/60)+' min':''}${state.progress[e.id]?.played?' / Played':''}</small></button>${actions}<button class="app-row-menu" data-episode-menu="${id}" aria-label="Actions for ${title}">${icon('more')}</button><button data-play="${id}" aria-label="${playing?'Pause':'Play'} ${title}">${icon(playing?'pause':'play')}</button></div></div>`+(showTransfer&&activeDownload?.id===e.id?transfer(e.id):'');
  }).join('');
}
function epHeader(e){return `<div class="pb-detail"><img class="app-cover" src="${esc(image(e.image))}" alt=""><div><p class="pb-muted">${esc(e.show)}</p><p class="pb-episode">${esc(e.title)}</p></div></div>`}
function epActions(e){
  const id=esc(e.id), queued=state.queue.includes(e.id), active=activeDownload?.id===e.id;
  return `<div class="pb-tools">${btn(`${queued?'data-remove':'data-queue'}="${id}"`,queued?'Remove from Up Next':'Add to Up Next')}${btn(`data-star="${id}" aria-pressed="${state.favorites.includes(e.id)}"`,state.favorites.includes(e.id)?'Remove favorite':'Favorite')}${active?'':btn(`data-save="${id}"`,downloadLabel(e.id))}${btn(`data-played="${id}"`,playedLabel(e.id))}</div>`+transfer(e.id);
}
function transfer(id){
  const active=activeDownload?.id===id, issue=transferIssue?.id===id?transferIssue:null;
  const e=episode(id);if(!e||!active&&!issue)return '';
  return `<section class="app-transfer" aria-label="Episode download"${issue?' data-phase="failed"':''}><div class="app-transfer-top"><strong>${esc(e.title)}</strong>${btn(`data-save="${esc(id)}"`,active?'Cancel download':'Retry')}</div>${active?'<progress data-transfer-progress aria-label="Download progress" max="100"></progress><p class="app-transfer-label" data-transfer-label>Preparing download…</p>':`<p class="app-transfer-label" role="status">${esc(issue.message)}</p>`}</section>`;
}
function drawTransfer(){
  const d=activeDownload, meter=$('[data-transfer-progress]',sheet), label=$('[data-transfer-label]',sheet);
  if(!d||!meter||!label)return;
  const percent=d.total?Math.min(100,Math.floor(d.bytes/d.total*100)):null;
  if(percent===null)meter.removeAttribute('value');else meter.value=percent;
  const amount=bytes=>`${(bytes/1_000_000).toFixed(1)} MB`;
  const text=d.preparing?'Preparing download…':percent===100?'100% · Saving to this device…':percent===null?`${amount(d.bytes)} downloaded`:`${percent}% · ${amount(d.bytes)} of ${amount(d.total)}`;
  if(label.textContent!==text){label.textContent=text;meter.setAttribute('aria-valuetext',text)}
}
function settingsField(k,label){return `<label class="pb-field">${label}<select data-setting="${k}">${[5,10,15,20,25,30,45,60,90].map(n=>`<option value="${n}" ${state.settings[k]===n?'selected':''}>${n} seconds</option>`).join('')}</select></label>`}
function panel(){
  const e=current();
  switch(view){
    case 'player':return e?epHeader(e)+`<div class="pb-times"><span data-bind="position"></span><span data-bind="remaining"></span></div><input data-seek type="range" min="0" step="1" aria-label="Seek in episode"><div class="pb-transport">${btn('data-action="back"',icon('back')+state.settings.back+' s')}${btn('data-action="toggle"','<span data-bind="playIcon"></span><span data-bind="playLabel"></span>','pb-cta')}${btn('data-action="forward"',state.settings.forward+' s'+icon('forward'))}</div><div class="pb-tools">${tool('speed',state.settings.speed+'× speed')}${tool('queue','Up next')}${tool('sleep','Sleep timer')}</div>`+epActions(e):tool('search','Find a show');
    case 'detail':{const item=episode(detailId);return item?epHeader(item)+btn(`data-play="${esc(item.id)}"`,item.id===trackId&&!paused()?'Pause':'Play episode','pb-cta')+epActions(item)+(item.description?`<p class="pb-note app-panel-copy">${esc(item.description)}</p>`:'')+btn(`data-show="${esc(item.feedId)}"`,'More from this show'):''}
    case 'queue':return episodeRows(state.queue.map(episode).filter(Boolean),'queue')+`<div class="pb-tools">${tool('library','Choose an episode')}</div>`;
    case 'library':return `<div class="app-tools">${tool('search','Find a show')}${tool('favorites','Favorites')}${tool('downloads','Downloads')}${btn('data-refresh'+(busy?' disabled':''),busy==='refresh'?'Refreshing…':'Refresh shows')}</div>`+(state.feeds.length?state.feeds.map(f=>`<div class="app-result"><img class="app-cover" loading="lazy" src="${esc(image(f.image))}" alt=""><button class="pb-title" data-show="${esc(f.id)}"><strong>${esc(f.title)}</strong></button>${btn(`data-pin="${esc(f.id)}" aria-pressed="${f.pinned}"`,f.pinned?'Unpin':'Pin')}</div>`).join(''):'<p class="pb-note">Your library is empty. Add a show by name or feed URL.</p>');
    case 'actions':{const item=episode(detailId);return item?epHeader(item)+epActions(item):''}
    case 'show':{
      const f=feeds.get(feedId), all=state.episodes.filter(x=>x.feedId===feedId), visible=filter==='all'?all:all.filter(x=>!state.progress[x.id]?.played);
      return (f?`<div class="app-show-header"><img class="app-cover" src="${esc(image(f.image))}" alt=""><div><strong>Episodes</strong>${f.description?`<details><summary>About the show</summary><p>${esc(f.description)}</p></details>`:''}</div></div>`:'')+`<div class="app-tools app-show-filters">${btn('data-filter="all" aria-pressed="'+(filter==='all')+'"','All episodes','pb-choice')}${btn('data-filter="unplayed" aria-pressed="'+(filter==='unplayed')+'"','Unplayed','pb-choice')}</div>`+episodeRows(visible.slice(0,episodeLimit),'show')+(visible.length>episodeLimit?btn('data-more-episodes','Show more episodes'):'')+(f?`<div class="app-tools">${btn(`data-follow-state="${esc(f.id)}"`,'Unfollow show')}</div>`:'');
    }
    case 'favorites':return episodeRows(state.favorites.map(episode).filter(Boolean));
    case 'downloads':{
      const ongoing=activeDownload||transferIssue, list=[...saved].map(episode).filter(Boolean);
      return '<p class="pb-note">Episodes saved on this device play without a connection.</p>'+(ongoing?transfer(ongoing.id):'')+(list.length?episodeRows(list,'downloads'):activeDownload?'':savedReady?'<p class="pb-note">No saved episodes yet. Open an episode or use its actions menu to download it.</p>':'<p class="pb-note" role="status">Checking saved episodes…</p>');
    }
    case 'search':return `<form class="app-search" data-search-form><label for="query">Search for a podcast</label><input id="query" class="pb-search" name="query" value="${esc(query)}" required placeholder="Show name" maxlength="120" type="search">${btn('type="submit"'+(busy?' disabled':''),busy==='search'?'Searching…':'Search','pb-cta')}</form>`+(busy==='search'?'<p class="pb-note" role="status">Checking which results have a public audio feed…</p>':'')+results.map((r,i)=>{const followed=state.feeds.some(f=>f.url===r.url);return `<div class="app-result"><img class="app-cover" loading="lazy" src="${esc(image(r.image))}" alt=""><span><strong>${esc(r.title)}</strong><small>${esc(r.author)}</small></span>${btn(`data-follow="${i}"`+(busy||followed?' disabled':''),followed?'Following':busy===`follow:${i}`?'Following…':'Follow')}</div>`}).join('')+`<hr class="pb-hr"><form class="app-search" data-feed-form><label for="feed-url">Or paste a public RSS feed</label><input id="feed-url" class="pb-search" name="url" type="url" value="${esc(feedDraft)}" required maxlength="2048" placeholder="https://…/feed.xml">${btn('type="submit"'+(busy?' disabled':''),busy==='feed'?'Following…':'Follow')}</form>`;
    case 'settings':return settingsField('back','Skip back')+settingsField('forward','Skip ahead')+`<label class="pb-field">Remove played downloads<input type="checkbox" data-setting="cleanup" ${state.settings.cleanup?'checked':''}></label><div class="app-tools">${tool('appearance','Appearance')}${tool('speed','Playback speed')}${tool('sleep','Sleep timer')}</div>`+(isInstalled()?'':`<div class="app-tools">${btn('data-install','Install Podbud')}</div>`);
    case 'install':return `<div class="pb-note">${installationGuide()}</div>`;
    case 'appearance':return `<p class="pb-note">Choose a layout for this device. Playback keeps going.</p><div class="app-layouts">${layouts.map(l=>btn(`data-layout="${l.id}" aria-pressed="${activeLayout===l.id}"`,`<strong>${l.name}</strong><small>${l.description}</small>`,'pb-choice')).join('')}</div>`;
    case 'speed':return `<div class="pb-options">${[0.8,1,1.1,1.2,1.25,1.3,1.4,1.5,1.6,1.75,2,2.5,3].map(n=>btn(`data-speed="${n}" aria-pressed="${n===state.settings.speed}"`,n+'×','pb-choice')).join('')}</div>`;
    case 'sleep':return `<p class="pb-note">${sleep===-1?'Stops at the end of the episode.':sleep>Date.now()?'Stops at '+new Date(sleep).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+'.':'Off'}</p><div class="pb-options">${[[0,'Off'],[15,'15 minutes'],[30,'30 minutes'],[45,'45 minutes'],[60,'60 minutes'],[-1,'End of episode']].map(([n,t])=>btn(`data-sleep="${n}"`,t,'pb-choice')).join('')}</div>`;
  }
}
function drawPanel(){
  if(!sheet.open||!view)return;
  const y=sheet.scrollTop, focused=document.activeElement;
  const key=focused?.matches('button,select,input')&&sheet.contains(focused)?[...focused.attributes].find(a=>a.name.startsWith('data-')):null;
  const heading=view==='show'?(feeds.get(feedId)?.title||panes.show):panes[view];
  const back=stack.length?`<button data-panel-back aria-label="Back">${icon('left')}</button>`:'';
  const topScreen=handheld.matches&&!stack.length&&['library','downloads','queue'].includes(view);
  const right=topScreen?`<button data-view="settings" aria-label="Settings">${icon('settings')}</button>`:`<button data-close aria-label="Close panel">${icon('close')}</button>`;
  sheet.innerHTML=`<div class="pb-head">${back}<h2 id="panel-title" tabindex="-1">${esc(heading)}</h2>${right}</div><div class="pb-body">${panel()}<p id="panel-status" class="app-error" role="status">${esc(panelError)}</p></div>`;
  sheet.scrollTop=y;
  if(key)$(`[${key.name}="${CSS.escape(key.value)}"]`,sheet)?.focus({preventScroll:true});
  if(view==='player')drawTransport();else drawDock();
  drawTransfer();
}
function open(next,{reset=false,show,detail}={}){
  if(!panes[next])return;
  if(reset||!sheet.open){stack.length=0;top=destinations.some(([id])=>id===next)?next:next==='show'?'library':'home'}
  else if(view!==next||show&&show!==feedId||detail&&detail!==detailId)stack.push({view,feedId,detailId,filter,episodeLimit,y:sheet.scrollTop});
  if(show){feedId=show;filter='all';episodeLimit=40}
  if(detail)detailId=detail;
  view=next;panelError='';
  if(!sheet.open){if(handheld.matches)sheet.show();else sheet.showModal()}
  drawPanel();sheet.scrollTop=0;$('#panel-title',sheet).focus({preventScroll:true});
}
function panelBack(){
  if(!stack.length){closePanel();return}
  const previous=stack.pop();
  ({view,feedId,detailId,filter,episodeLimit}=previous);
  panelError='';drawPanel();sheet.scrollTop=previous.y;$('#panel-title',sheet).focus({preventScroll:true});
}
function closePanel(){
  const wasOpen=Boolean(view);
  root.inert=false;
  if(sheet.open)sheet.close();
  view='';stack.length=0;top='home';drawDock();
  if(wasOpen&&handheld.matches&&document.activeElement===document.body)$('[data-tab="home"]',dock).focus({preventScroll:true});
}
async function follow(url,token){
  if(busy)return;busy=token;panelError='';drawPanel();
  try{useState(await request('feeds',{url}));if(token==='feed')feedDraft='';note('Show added to your library');open('library')}
  catch(e){panelError=e.message}
  finally{busy='';drawPanel()}
}
async function download(id){
  if(activeDownload?.id===id){activeDownload.controller.abort();return}
  if(activeDownload){note('One download is already running.');return}
  if(saved.has(id)){try{await removeEpisode(id);saved.delete(id);note('Download removed')}catch(e){note(e.message)}drawPanel();return}
  const e=episode(id);if(!e)return;
  if(!navigator.onLine){transferIssue={id,message:'Connect to download this episode.'};drawPanel();return}
  const controller=new AbortController();activeDownload={id,controller,preparing:true,bytes:0,total:null};transferIssue=null;panelError='';drawDock();drawPanel();
  try{
    await saveEpisode(e,{signal:controller.signal,onProgress:(bytes,total)=>{
      Object.assign(activeDownload,{preparing:false,bytes,total});
      if(!transferFrame)transferFrame=requestAnimationFrame(()=>{transferFrame=0;drawTransfer()});
    }});
    saved.add(id);note('Saved on this device');
  }catch(error){
    if(error.name==='AbortError')note('Download cancelled');
    else{transferIssue={id,message:error.message};note(error.message)}
  }finally{activeDownload=null;drawDock();drawPanel()}
}
document.addEventListener('click',async event=>{
  const b=event.target.closest('button');if(!b||b.disabled)return;const d=b.dataset;
  if('close'in d){closePanel();return}
  if('panelBack'in d){panelBack();return}
  if(d.tab){if(d.tab==='home')closePanel();else open(d.tab,{reset:true});return}
  if('install'in d){
    if(isInstalled())return;
    if(!installPrompt){open('install');return}
    const prompt=installPrompt;installPrompt=null;b.disabled=true;
    try{await prompt.prompt();await prompt.userChoice}
    catch{if(view==='settings'&&sheet.open&&!isInstalled())open('install')}
    finally{if(view==='settings')drawPanel()}
    return;
  }
  if(d.view){open(d.view);return}
  if(d.detail){open('detail',{detail:d.detail});return}
  if(d.episodeMenu){open('actions',{detail:d.episodeMenu});return}
  if(d.show){open('show',{show:d.show});return}
  if(d.play){if(trackId===d.play&&!paused())audio.pause();else void start(d.play);drawPanel();return}
  if(d.action==='toggle'){toggle();return}
  if(d.action==='back'||d.action==='forward'){jump(state.settings[d.action]*(d.action==='back'?-1:1));return}
  if(d.layout){try{await selectLayout(d.layout);drawPanel()}catch(e){panelError=e.message;drawPanel()}return}
  if(d.save){void download(d.save);return}
  if(d.queue){if(!state.queue.includes(d.queue)){change({type:'enqueue',id:d.queue});note('Added to Up Next')}else note('Already in Up Next');drawPanel();return}
  if(d.refresh!==undefined){if(busy)return;busy='refresh';drawPanel();try{useState(await request('refresh',{}));note('Shows refreshed')}catch(e){panelError=e.message}finally{busy='';drawPanel()}return}
  if(d.follow!==undefined&&results[d.follow]){await follow(results[d.follow].url,'follow:'+d.follow);return}
  if(d.move){const ids=state.queue.slice(),i=ids.indexOf(d.move);if(i>0){[ids[i-1],ids[i]]=[ids[i],ids[i-1]];change({type:'queueOrder',ids})}}
  else if(d.remove)change({type:'dequeue',id:d.remove});
  else if(d.star)change({type:'favorite',id:d.star,value:!state.favorites.includes(d.star)});
  else if(d.pin)change({type:'pin',id:d.pin,value:!feeds.get(d.pin)?.pinned});
  else if(d.played){const p=state.progress[d.played], played=!p?.played;change({type:'progress',id:d.played,position:played?p?.position||0:0,duration:p?.duration||episode(d.played)?.duration||0,played,updatedAt:Math.max(Date.now(),lastStamp+1)});cleanupPlayedDownloads()}
  else if(d.followState){change({type:'followState',id:d.followState,value:false});open('library');return}
  else if(d.speed){const speed=Number(d.speed);audio.playbackRate=speed;change({type:'settings',value:{speed}})}
  else if(d.filter){filter=d.filter;episodeLimit=40}
  else if('moreEpisodes'in d)episodeLimit+=40;
  else if(d.sleep!==undefined){const n=Number(d.sleep);sleep=n>0?Date.now()+n*60000:n}
  else return;
  drawPanel();
});
document.addEventListener('change',e=>{const el=e.target;if(el.matches('[data-seek]'))seek(Number(el.value));else if(el.dataset.setting){change({type:'settings',value:{[el.dataset.setting]:el.type==='checkbox'?el.checked:Number(el.value)}});if(el.dataset.setting==='cleanup')cleanupPlayedDownloads()}});
document.addEventListener('submit',async e=>{
  if(e.target.matches('[data-feed-form]')){e.preventDefault();feedDraft=new FormData(e.target).get('url').trim();await follow(feedDraft,'feed');return}
  if(!e.target.matches('[data-search-form]'))return;e.preventDefault();if(busy)return;
  query=new FormData(e.target).get('query').trim();if(!query)return;
  busy='search';panelError='';results=[];drawPanel();
  try{results=await request('search?q='+encodeURIComponent(query));if(!results.length)panelError='No matches with a usable public feed. Try a more specific show name or paste its RSS address.'}catch(err){panelError=err.message}
  finally{busy='';drawPanel()}
});
sheet.addEventListener('click',e=>{if(e.target!==sheet||handheld.matches)return;const r=sheet.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closePanel()});
sheet.addEventListener('close',()=>{if(!sheet.open)closePanel()});
handheld.addEventListener('change',()=>{
  if(!sheet.open){drawDock();return}
  sheet.close();if(handheld.matches)sheet.show();else sheet.showModal();drawPanel();
});
window.addEventListener('online',()=>void sync());
window.addEventListener('pagehide',()=>{if(!paused())savePosition();if(!inFlight&&pending.length&&navigator.onLine)void request('actions',{actions:pending.slice(0,50)},{keepalive:true}).catch(()=>{})});
document.addEventListener('visibilitychange',()=>{if(document.hidden){if(!paused())savePosition();void sync()}else if(Date.now()-syncedAt>3000)void sync()});
setInterval(()=>{if(!document.hidden||pending.length)void sync()},15000);
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();
  if(!isInstalled())installPrompt=event;
});
function refreshInstallOption(){
  if(!isInstalled())return;
  installPrompt=null;
  if(view==='install')panelBack();else if(view==='settings')drawPanel();
}
window.addEventListener('appinstalled',()=>{installed=true;refreshInstallOption()});
standalone.addEventListener('change',refreshInstallOption);
buildDock();
bindEpisodeSwipes(document);
project();
registerMediaActions();
updateMediaMetadata(current());
updateMediaPosition();
void listSaved().then(items=>{saved=new Set(items);cleanupPlayedDownloads()}).catch(()=>{}).finally(()=>{savedReady=true;if(view==='downloads')drawPanel()});
void initOffline().catch(()=>{});
void sync();
try{await selectLayout(get('layout','edition'))}catch{try{await selectLayout('edition')}catch{$('.app-boot p').textContent='The app could not load its layout. Reconnect and reload.'}}
