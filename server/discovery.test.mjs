import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedResults } from './discovery.mjs';
const make=(title,path,author='Publisher')=>({title,author,url:`https://feeds.example.net/${path}`});
const feed=(title,path)=>({title,documentUrl:`https://feeds.example.net/${path}`,episodes:[{audio:'https://audio.example.net/episode.mp3'}]});

test('matches punctuation and returns only usable publisher audio feeds',async()=>{
  const queried=[];
  const results=await verifiedResults('Today Explained',[[make('A Daily News Show','similar'),make('Today, Explained','main','Vox'),make('Today, Explained','dead')],[make('Today Explained','redirect'),make('Today Explained','video')]],async url=>{
    const path=new URL(url).pathname.slice(1);queried.push(path);
    if(path==='dead')throw new Error('Gone');
    if(path==='video')return {title:'Video only',episodes:[]};
    if(path==='main'||path==='redirect')return {...feed('Today, Explained','main'),author:'Vox Media'};
    return feed('Daily News','similar');
  });
  assert.equal(queried[0],'main');
  assert.equal(results[0].author,'Vox Media');
  assert.deepEqual(results.map(x=>[x.title,x.url]),[['Today, Explained','https://feeds.example.net/main'],['Daily News','https://feeds.example.net/similar']]);
});

test('keeps main directory order for ties and excludes invalid or duplicate URLs',async()=>{
  const calls=[];
  const results=await verifiedResults('The Daily',[[make('The Daily','nyt','The New York Times'),make('The Daily','nyt'),{title:'The Daily',url:'http://127.0.0.1/feed'}],[make('The Daily','other')]],async url=>{calls.push(url);return feed('The Daily',new URL(url).pathname.slice(1))});
  assert.deepEqual(calls,['https://feeds.example.net/nyt','https://feeds.example.net/other']);
  assert.equal(results[0].author,'The New York Times');
});

test('ranks an active successor above a years-old exact-name feed',async()=>{
  const results=await verifiedResults('Techmeme Ride Home',[[make('Tech Brew Ride Home','current')],[make('Techmeme Ride Home','retired')]],async url=>{
    const path=new URL(url).pathname.slice(1);
    const result=feed(path==='current'?'Tech Brew Ride Home':'Techmeme Ride Home',path);
    result.episodes[0].published=path==='current'?new Date().toISOString():'2021-02-10T00:00:00Z';
    return result;
  });
  assert.deepEqual(results.map(x=>x.title),['Tech Brew Ride Home','Techmeme Ride Home']);
});
