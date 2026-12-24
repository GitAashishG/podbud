import { HttpError, publicUrl } from './input.mjs';
import { plainText, probeFeed } from './feeds.mjs';
import { readPublic } from './network.mjs';

const MAX_CANDIDATES = 12;
const MAX_RESULTS = 6;
const SEARCH_TTL = 10 * 60_000;
const searchCache = new Map();
const normalize = s => s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

function urlOf(value) {
  try { return value ? publicUrl(value).href : ''; } catch { return ''; }
}

function rank(title, author, query) {
  if (title === query) return 100;
  if (` ${title} `.includes(` ${query} `)) return 75;
  const terms = query.split(' ').filter(Boolean);
  if (!terms.length) return 0;
  const names = new Set(title.split(' '));
  const words = new Set((title+' '+author).split(' '));
  const matches = terms.filter(word => names.has(word)).length;
  if (terms.every(word => words.has(word))) return 48 + matches/terms.length*20;
  return matches/terms.length*34;
}

export async function verifiedResults(query, sources, probe, signal) {
  const normalized = normalize(query);
  const candidates = sources.flatMap((rows, source) => rows.map((item, index) => {
    const title = plainText(item.title, 500), author = plainText(item.author, 500), url = urlOf(item.url);
    return { title, author, url, image: urlOf(item.image), order: source*2 + index/100, score: rank(normalize(title), normalize(author), normalized) };
  })).filter(item => item.title && item.url).sort((a,b) => b.score-a.score || a.order-b.order);
  const urls = new Set();
  const unique = candidates.filter(item => { if (urls.has(item.url)) return false; urls.add(item.url); return true; }).slice(0,MAX_CANDIDATES);
  const found=[]; urls.clear();
  const staleBefore=Date.now()-365*24*60*60*1000;
  const stalePenalty=80;
  // Unchecked candidates can only lose rank. Stop when they cannot enter the first page.
  for(let offset=0;offset<unique.length;offset+=3){
    if(found.length>=MAX_RESULTS){
      const cutoff=found.slice().sort((a,b)=>b.score-a.score || a.order-b.order)[MAX_RESULTS-1];
      if(cutoff.score>=unique[offset].score)break;
    }
    if(signal?.aborted)break;
    const batch = await Promise.allSettled(unique.slice(offset,offset+3).map(async item => {
      const feed=await probe(item.url,signal);
      if(!feed.episodes.length || !feed.episodes.some(e=>e.audio))return null;
      const published=Date.parse(feed.episodes[0].published);
      const score=item.score-(Number.isFinite(published)&&published>0&&published<staleBefore?stalePenalty:0);
      const show={title:feed.title||item.title,author:feed.author||item.author,url:urlOf(feed.documentUrl)||item.url,image:feed.image||item.image};
      return {show,score,order:item.order};
    }));
    for(const result of batch){
      if(result.status!=='fulfilled'||!result.value||urls.has(result.value.show.url))continue;
      urls.add(result.value.show.url);found.push(result.value);
    }
  }
  return found.sort((a,b)=>b.score-a.score || a.order-b.order).slice(0,MAX_RESULTS).map(result=>result.show);
}

async function directoryData(url, signal) {
  const {body}=await readPublic(url,{signal,maxBytes:2*1024*1024,timeoutMs:4000,accept:'application/json'});
  return JSON.parse(body);
}

async function apple(query, signal) {
  const url = new URL('https://itunes.apple.com/search');
  url.search=new URLSearchParams({term:query,media:'podcast',entity:'podcast',country:'US',limit:'25'});
  const data=await directoryData(url,signal);
  if(!Array.isArray(data.results))throw new Error('Invalid Apple Podcast response');
  return data.results.slice(0,25).map(x=>({title:x.collectionName||x.trackName,author:x.artistName,image:x.artworkUrl600||x.artworkUrl100,url:x.feedUrl}));
}

async function gpodder(query, signal) {
  const url=new URL('https://gpodder.net/search.json');url.searchParams.set('q',query);
  const data=await directoryData(url,signal);
  if(!Array.isArray(data))throw new Error('Invalid gpodder.net response');
  return data.slice(0,12).map(x=>({title:x.title,author:x.author,image:x.logo_url,url:x.url}));
}

export async function searchDirectory(query, signal) {
  if(typeof query!=='string'||query.trim().length>160||/[\u0000-\u001f]/.test(query))throw new HttpError(400,'Search must be at most 160 characters.');
  const term=query.trim().replace(/\s+/g,' '), key=term.toLowerCase();
  if(!normalize(term))return [];
  const hit=searchCache.get(key);
  if(hit&&Date.now()-hit.time<SEARCH_TTL)return hit.results;
  const budget=AbortSignal.timeout(14_000), bounded=signal?AbortSignal.any([signal,budget]):budget;
  const directories=await Promise.allSettled([apple(term,bounded),gpodder(term,bounded)]);
  const rows=directories.map(r=>r.status==='fulfilled'?r.value:[]);
  let results=await verifiedResults(term,rows,probeFeed,bounded);
  if(!results.length&&!bounded.aborted){
    // Retry an empty discovery once, but never block the RSS fallback indefinitely.
    try{results=await verifiedResults(term,[await apple(term,bounded)],probeFeed,bounded)}catch{}
  }
  if(!results.length&&hit)return hit.results;
  if(!results.length&&directories.every(r=>r.status==='rejected'))throw new HttpError(502,'Podcast directories are unavailable. You can still paste a public RSS feed.');
  if(results.length){
    if(searchCache.size>=96)searchCache.delete(searchCache.keys().next().value);
    searchCache.set(key,{time:Date.now(),results});
  }
  return results;
}
