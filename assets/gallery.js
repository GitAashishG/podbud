'use strict';
const names = {edition:'Edition',receiver:'Receiver',index:'Index',sleeve:'Sleeve'};
const controls = [...document.querySelectorAll('.picks input')];
const compare = document.querySelector('#compare'), section = document.querySelector('#comparison'), frames = section.querySelector('.frames');
let saved = []; try { saved = JSON.parse(localStorage.getItem('podbud.shortlist')) || []; } catch {}
for(const box of controls) box.checked = Array.isArray(saved) && saved.slice(0,2).includes(box.value);
function update(){const picks=controls.filter(x=>x.checked).map(x=>x.value); for(const b of controls)b.disabled=!b.checked&&picks.length===2; compare.disabled=picks.length!==2; document.querySelector('#selection').textContent=picks.length?picks.map(x=>names[x]).join(' and ')+(picks.length===1?' selected. Choose one more to compare.':' selected.'):'Choose up to two designs.'; try{localStorage.setItem('podbud.shortlist',JSON.stringify(picks))}catch{};return picks}
function closeComparison(){section.hidden=true;frames.replaceChildren()}
for(const b of controls)b.onchange=()=>{closeComparison();update()};
compare.onclick=()=>{const picks=update();if(picks.length!==2)return;frames.replaceChildren(...picks.map(k=>{const a=document.createElement('article'),h=document.createElement('h3'),i=document.createElement('iframe');h.textContent=names[k];i.title=names[k]+' interactive design';i.src='designs/'+k+'.html';a.append(h,i);return a}));section.hidden=false;section.scrollIntoView({block:'start'});document.querySelector('#close').focus({preventScroll:true})};
document.querySelector('#close').onclick=()=>{closeComparison();compare.focus()};update();
