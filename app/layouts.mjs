export const layouts = [
  {id:'edition', name:'Edition', description:'Read the latest like a morning paper.'},
  {id:'receiver', name:'Receiver', description:'A dark listening console with prominent controls.'},
  {id:'index', name:'Index', description:'A compact workspace with Up Next alongside the player.'},
  {id:'sleeve', name:'Sleeve', description:'A record shelf that puts cover art first.'}
];
const loaded = new Map();
const slots = {
  edition:['.ed-story','.ed-source','.ed-story-title','.ed-byline > span'],
  receiver:['.rx-station','.rx-station-text strong','.rx-episode','.rx-duration'],
  index:['.ix-record','.ix-podcast','.ix-episode','.ix-duration'],
  sleeve:['.sl-tile','.sl-name','.sl-episode','.sl-length']
};

export async function design(id) {
  if (!Object.hasOwn(slots,id)) throw new Error('Unknown layout');
  if (!loaded.has(id)) {
    const request = fetch(`/designs/${id}.html`).then(async response => {
      if (!response.ok) throw new Error('The layout could not load');
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      return {css:page.querySelector('style').textContent, className:page.body.className, shell:page.body.firstElementChild};
    }).catch(error => {loaded.delete(id); throw error});
    loaded.set(id,request);
  }
  const layout=await loaded.get(id);
  return {...layout,shell:layout.shell.cloneNode(true)};
}

export function pinnedSlot(shell, id) {
  const [row,show,title,duration]=slots[id];
  const first=shell.querySelector(row), parent=first.parentElement, end=first.nextElementSibling;
  const marker=document.createComment('pinned');
  parent.insertBefore(marker,end);
  for(const sample of parent.querySelectorAll(row)) sample.remove();
  let inserted=[];
  return (episodes,image) => {
    inserted.forEach(node=>node.remove());
    inserted=episodes.map(episode=>{
      const node=first.cloneNode(true);
      node.querySelector(show).textContent=episode.show;
      node.querySelector(title).textContent=episode.title;
      node.querySelector(duration).textContent=episode.duration?Math.ceil(episode.duration/60)+' min':'';
      node.querySelector('img').src=image(episode.image);
      const browse=node.querySelector('[data-detail]');
      delete browse.dataset.detail;browse.dataset.show=episode.feedId;
      browse.setAttribute('aria-label',`Browse ${episode.show} episodes`);
      for(const [kind,label] of [['play','Play'],['queue','Queue']]){
        const button=node.querySelector(`[data-${kind}]`);
        if(button){button.dataset[kind]=episode.id;button.setAttribute('aria-label',`${label} ${episode.title}`)}
      }
      return node;
    });
    if(!inserted.length){const empty=document.createElement(parent.tagName==='UL'?'li':'p');empty.className='app-pins-empty';empty.textContent='Pin a show in your library to see its latest episode here.';inserted.push(empty)}
    marker.before(...inserted);
  };
}
