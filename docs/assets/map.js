import { refreshArchive, stopWatching } from './recordings.js?v=6';

const el = id => document.getElementById(id);
const nodes = {
  Todoist:[104,62], Notion:[464,62], Fireflies:[104,216], 'Cloudflare R2':[464,162],
  'GitHub Actions':[464,266], Obsidian:[822,266], WhatsApp:[104,364], Zotero:[464,364], ChatGPT:[104,444]
};
// One selectable link per transfer. The carrier of the audio archive is GitHub Actions.
const links = [
  ['tasks','inbox','Todoist','Notion','Inbox task','M199 62H362',281,62],
  ['markdown','thoughts','Notion','Obsidian','Markdown','M559 62H775Q822 62 822 109V229',684,62],
  ['audio','recordings','Fireflies','Cloudflare R2','MP3 + JSON','M199 205C258 205 288 162 362 162',280,182],
  ['export','recordings','Fireflies','GitHub Actions','Export job','M199 228C260 228 298 266 362 266',280,247],
  ['pull','pull','Cloudflare R2','Obsidian','Pull · planned','M559 162H708Q778 162 778 229',640,162],
  ['chat','whatsapp','WhatsApp','Obsidian','Chat export','M199 364H236C271 364 239 316 284 316H716Q746 316 746 303',311,316],
  ['reference','reading','Zotero','Obsidian','Reference','M559 364H729Q784 364 784 303',646,364],
  ['conversation','chatgpt','ChatGPT','Obsidian','Conversation','M199 444H770Q822 444 822 392V303',444,444]
].map(([id,route,from,to,label,d,x,y])=>({id,route,from,to,label,d,x,y}));

// Both layouts share the same app nodes, routes and selection state.
const mobileNodes = {
  Fireflies:[184,28], 'GitHub Actions':[86,130], 'Cloudflare R2':[282,130],
  Todoist:[86,210], Notion:[86,310], Obsidian:[282,310],
  WhatsApp:[61,470,108], Zotero:[184,470,104], ChatGPT:[307,470,108]
};
// Path, dot, label position and short label.
const mobileEdges = {
  audio:['M218 49C218 81 282 73 282 106',250,77,307,72,'Archive'],
  export:['M150 49C150 81 86 73 86 106',118,77,59,72,'Export'],
  pull:['M282 151V286',282,218,318,222,'Pull'],
  tasks:['M86 231V286',86,258,126,262,'Task'],
  markdown:['M158 310H207',184,310,184,285,'Note'],
  chat:['M61 449V390Q61 366 85 366H222Q246 366 246 334',61,405,61,432,'Chat'],
  reference:['M184 449V410Q184 388 206 388H254Q282 388 282 360V334',184,410,184,435,'Reference'],
  conversation:['M307 449V388C307 367 318 363 318 334',307,405,307,432,'Chat']
};
const descriptions = {
  overview:'Tap a dot to see what you can do. Dashed lines show connections that are unavailable here.',
  inbox:'Move Todoist Inbox tasks into Notion.',
  thoughts:'Save Notion thoughts as Markdown in Obsidian.',
  recordings:'Review which recordings, transcripts and summaries have a copy in Cloudflare R2.',
  pull:'Pull the recording, transcript and summary from R2 into the open Obsidian folder.',
  whatsapp:'Save exported WhatsApp chats in Obsidian.',
  chatgpt:'Save ChatGPT conversations in Obsidian.',
  reading:'Bring Zotero references into Obsidian.',
  'thought-sync':'Compare Todoist and Notion in the offline preview.'
};
const menu = Array.from(document.querySelectorAll('.rail a'));
const name = route => menu.find(a=>a.hash==='#'+route).firstChild.textContent.trim();
const svg = (tag,attrs={},text='') => {
  const node = document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
  node.textContent=text;
  return node;
};
const groups = new Map();
const select = key => {
  if(location.hash==='#'+key) render();
  else location.hash=key;
};
for(const edge of links){
  const {id,from,to,label,d,x,y}=edge;
  const title = from+' to '+to+' · '+label;
  const g = svg('g',{class:edge.route==='recordings'?'connection':'connection planned',role:'button',tabindex:0,'aria-label':title,'aria-controls':'commands'});
  const path = svg('path',{d,class:'wire','marker-end':'url(#arrow)'});
  g.append(svg('title',{},title),path,svg('path',{d,class:'hit'}),
    svg('text',{x,y:y-19},label),
    svg('circle',{cx:x,cy:y,r:21,class:'hit'}),svg('circle',{cx:x,cy:y,r:12,class:'ring'}),
    svg('circle',{cx:x,cy:y,r:5.5,class:'dot'}));
  const compact=g.cloneNode(true);
  const [pathData,cx,cy,tx,ty,short]=mobileEdges[id];
  for(const line of compact.querySelectorAll('path'))line.setAttribute('d',pathData);
  for(const circle of compact.querySelectorAll('circle')){
    circle.setAttribute('cx',cx);
    circle.setAttribute('cy',cy);
  }
  const caption=compact.querySelector('text');
  caption.setAttribute('x',tx);
  caption.setAttribute('y',ty);
  caption.textContent=short;
  const choose=()=>select('step-'+id);
  edge.controls=[g,compact];
  for(const control of edge.controls){
    control.addEventListener('click',choose);
    control.addEventListener('keydown',event=>{
      if(event.key==='Enter'||event.key===' '){event.preventDefault();choose()}
    });
  }
  el('map').append(g);
  el('compact-map').append(compact);
}
const phoneArrow=el('arrow').cloneNode(true);
phoneArrow.id='phone-arrow';
const defs=svg('defs');
defs.append(phoneArrow);
el('compact-map').prepend(defs);
for(const line of el('compact-map').querySelectorAll('.wire'))line.setAttribute('marker-end','url(#phone-arrow)');
for(const [label,[x,y]] of Object.entries(nodes)){
  const group=svg('g',{class:'app',transform:'translate('+x+' '+y+')'});
  group.append(svg('rect',{x:-95,y:-30,width:190,height:60,rx:15}),svg('text',{y:6},label));
  el('map').append(group);
  const [mx,my,width=144]=mobileNodes[label];
  const phone=svg('g',{class:'app',transform:'translate('+mx+' '+my+')'});
  phone.append(svg('rect',{x:-width/2,y:-21,width,height:42,rx:11}),svg('text',{y:5},label));
  el('compact-map').append(phone);
  groups.set(label,[group,phone]);
}
let inboxReady=false;
function showInbox(){
  const active=location.hash==='#inbox'||location.hash==='#step-tasks';
  el('inbox-state').textContent=inboxReady?'':'Offline';
  for(const control of links.find(edge=>edge.id==='tasks').controls)control.classList.toggle('planned',!inboxReady);
  if(!active)return;
  el('inbox-panel').hidden=!inboxReady;
  el('info').hidden=inboxReady;
  if(!inboxReady){
    el('selection').textContent='Inbox transfer · Unavailable';
    el('explanation').textContent='This site is not connected to the Todoist inbox. Preview and import are unavailable.';
    el('shortcut').href='#overview';
    el('shortcut').textContent='All automations';
  }
}
function render(){
  const hash=location.hash.slice(1);
  const key=({'transcripts':'recordings','step-transcript':'step-export','step-note':'step-pull'})[hash]||hash;
  const step=links.find(edge=>'step-'+edge.id===key);
  const route=step?.route || (Object.hasOwn(descriptions,key)?key:'overview');
  const chain=links.filter(edge=>edge.route===route);
  const fireflies=route==='recordings';
  document.querySelector('.desk').classList.toggle('inventory-open',fireflies);
  const chosen=step&&!fireflies?[step]:chain;
  const overview=route==='overview';
  const title=overview?'All automations':route==='pull'?'Obsidian pull · Planned':name(route);
  el('map-title').textContent=step&&!fireflies?step.from+' → '+step.to:title;
  el('description').textContent=step&&chain.length>1&&!fireflies?
    title+' · Step '+(chain.indexOf(step)+1)+' of '+chain.length+' · '+step.label:descriptions[route];
  document.title=title+' · Parishka’s automations';
  for(const a of menu){
    if(a.hash==='#'+route || (route==='pull'&&a.hash==='#recordings')) a.setAttribute('aria-current',step?'location':'page');
    else a.removeAttribute('aria-current');
    a.onclick=event=>{event.preventDefault();select(a.hash.slice(1))};
  }
  document.querySelector('.diagram').classList.toggle('filtered',chosen.length>0);
  for(const edge of links){
    const active=chosen.includes(edge);
    for(const control of edge.controls){
      control.classList.toggle('active',active);
      control.setAttribute('aria-pressed',String(active));
    }
  }
  for(const [app,layouts] of groups)for(const g of layouts)g.classList.toggle('active',chosen.some(e=>e.from===app||e.to===app));
  el('selection').textContent=overview?'Using the map':fireflies?'Fireflies · Archive status':step?title+' · '+step.label:title;
  el('inbox-panel').hidden=route!=='inbox';
  el('archive-panel').hidden=route!=='recordings';
  el('sync-panel').hidden=route!=='thought-sync';
  el('info').hidden=['inbox','recordings','thought-sync'].includes(route);
  el('explanation').textContent=overview?'Select an automation above to see its status and controls here.':
    route==='pull'?'Planned. Pulling files and removing R2 copies will be controlled from inside Obsidian.':
    step?'This connection is not set up on this dashboard.':'This automation is not set up on this dashboard.';
  el('shortcut').hidden=overview;
  el('shortcut').href=step&&route!=='pull'?'#'+route:'#overview';
  el('shortcut').textContent=step&&route!=='pull'?'Show full automation':'All automations';
  showInbox();
  const toggle=el('toggle-map');
  toggle.hidden=route!=='recordings';
  const expand=show=>{
    el('diagram').hidden=!show;
    toggle.setAttribute('aria-expanded',String(show));
    toggle.textContent=show?'Hide flowchart':'Show flowchart';
  };
  expand(route!=='recordings'||Boolean(step));
  toggle.onclick=()=>expand(el('diagram').hidden);
  if(fireflies)refreshArchive();
  else stopWatching();
  if(window.matchMedia('(max-width: 900px)').matches){
    const rail=document.querySelector('.rail'), item=rail.querySelector('[aria-current]');
    rail.scrollLeft+=item.getBoundingClientRect().left-(rail.clientWidth-item.offsetWidth)/2;
    if(step)requestAnimationFrame(()=>el('commands').scrollIntoView({block:'start'}));
  }
}
window.addEventListener('hashchange',render);
render();
fetch('/api/inbox/ready',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
  .then(r=>r.ok?r.json():null).then(data=>{inboxReady=data?.ready===true;showInbox()}).catch(()=>{});
