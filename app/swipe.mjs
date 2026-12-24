// Horizontal touch drag only. Vertical scrolling and browser edge gestures win.
export function bindEpisodeSwipes(root) {
  let gesture = null, opened = null, blocked = null;
  const side = (row, direction) => row.querySelector(direction > 0 ? '.app-reveal-start' : '.app-reveal-end');
  const slide = row => row.querySelector('.app-slide');
  const shift = (row, x) => slide(row).style.setProperty('--slide-offset', `${x}px`);
  function settle(row, direction) {
    if (!row?.isConnected) {opened=null;return}
    const selected = direction && side(row, direction);
    for (const actions of row.querySelectorAll('.app-reveal')) {
      const available = actions === selected;
      actions.inert = !available;
      actions.setAttribute('aria-hidden', String(!available));
    }
    slide(row).classList.remove('app-dragging');
    shift(row, selected ? direction * selected.offsetWidth : 0);
    opened = selected ? {row,direction} : null;
  }
  root.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' || !e.isPrimary || e.clientX < 24 || e.clientX > innerWidth-24) return;
    const face=e.target.closest('.app-slide'), row=face?.closest('.app-episode');
    if (!row) return;
    if (opened && opened.row!==row) settle(opened.row,0);
    const initial=opened?.row===row ? opened.direction : 0;
    gesture={id:e.pointerId,x:e.clientX,y:e.clientY,row,initial,dragging:false,offset:0};
  });
  root.addEventListener('pointermove', e => {
    const g=gesture;
    if (!g || g.id!==e.pointerId || !g.row.isConnected) return;
    const dx=e.clientX-g.x, dy=e.clientY-g.y;
    if (!g.dragging) {
      if (Math.abs(dy)>9 && Math.abs(dy)>Math.abs(dx)) {gesture=null;return}
      if (Math.abs(dx)<9 || Math.abs(dx)<Math.abs(dy)*1.3) return;
      g.dragging=true;
      g.row.setPointerCapture(e.pointerId);
      slide(g.row).classList.add('app-dragging');
    }
    const origin=g.initial ? g.initial*side(g.row,g.initial).offsetWidth : 0;
    const min=-side(g.row,-1).offsetWidth, max=side(g.row,1).offsetWidth;
    g.offset=Math.max(min,Math.min(max,origin+dx));
    shift(g.row,g.offset);
  });
  function end(e, cancelled) {
    const g=gesture;
    if (!g || g.id!==e.pointerId) return;
    gesture=null;
    if (!g.dragging || !g.row.isConnected) return;
    if(!cancelled) blocked={row:g.row,until:performance.now()+430};
    settle(g.row,cancelled ? g.initial : Math.abs(g.offset)>=38 ? Math.sign(g.offset) : 0);
  }
  root.addEventListener('pointerup', e=>end(e,false));
  root.addEventListener('pointercancel', e=>end(e,true));
  root.addEventListener('click', e=>{
    const row=e.target.closest('.app-episode');
    if (row && blocked?.row===row && performance.now()<blocked.until && !e.target.closest('.app-reveal')) {blocked=null;e.preventDefault();e.stopImmediatePropagation();return}
    blocked=null;
    if(opened&&e.target.closest('.app-reveal')?.closest('.app-episode')!==opened.row)settle(opened.row,0);
  },true);
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&opened?.row.isConnected){
      const {row}=opened;settle(row,0);slide(row).querySelector('button')?.focus();e.preventDefault();e.stopImmediatePropagation();
    }
  },true);
}
