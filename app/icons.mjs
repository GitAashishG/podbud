const paths={play:'<path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/>',pause:'<path d="M8 5v14m8-14v14" stroke-width="4"/>',back:'<path d="M7 8H2V3m1 5a9 9 0 1 1 0 8"/>',forward:'<path d="M17 8h5V3m-1 5a9 9 0 1 0 0 8"/>',queue:'<path d="M3 5h15M3 10h11M3 15h7m5-2 5 3-5 3z"/>',plus:'<path d="M12 5v14M5 12h14"/>',search:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5"/>',home:'<path d="m3 11 9-8 9 8v9H4v-9m5 9v-6h6v6"/>',library:'<path d="M4 4v16m5-16v16m4-16v16m3-15 4 14"/>',chevron:'<path d="m9 5 7 7-7 7"/>',settings:'<path d="M3 7h5m5 0h8M3 17h10m5 0h3"/><circle cx="10.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',arrow:'<path d="M4 12h15m-5-5 5 5-5 5"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>',up:'<path d="m6 15 6-6 6 6"/>',down:'<path d="m6 9 6 6 6-6"/>'};
Object.assign(paths,{
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  left:'<path d="m14 5-7 7 7 7"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
});
export const icon=name=>`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]||''}</svg>`;
