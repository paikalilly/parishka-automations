import { refreshArchive } from './recordings.js';

const el = id => document.getElementById(id);
const nodes = {
  Todoist:[104,62], Notion:[464,62], Fireflies:[104,216], 'Cloudflare R2':[464,162],
  GitHub:[464,266], Obsidian:[822,266], WhatsApp:[104,364], Zotero:[464,364], ChatGPT:[104,444]
};
// One selectable link per transfer. The carrier of the audio archive is GitHub Actions.
const links = [
  ['tasks','inbox','Todoist','Notion','Inbox task','M199 62H362',281,62],
  ['markdown','thoughts','Notion','Obsidian','Markdown','M559 62H775Q822 62 822 109V229',684,62],
  ['audio','recordings','Fireflies','Cloudflare R2','Audio + JSON','M199 205C258 205 288 162 362 162',280,182],
  ['transcript','transcripts','Fireflies','GitHub','Transcript','M199 228C260 228 298 266 362 266',280,247],
  ['note','transcripts','GitHub','Obsidian','Note','M559 266H720',640,266],
  ['chat','whatsapp','WhatsApp','Obsidian','Chat export','M199 364H236C271 364 239 316 284 316H716Q746 316 746 303',311,316],
  ['reference','reading','Zotero','Obsidian','Reference','M559 364H729Q784 364 784 303',646,364],
  ['conversation','chatgpt','ChatGPT','Obsidian','Conversation','M199 444H770Q822 444 822 392V303',444,444]
].map(([id,route,from,to,label,d,x,y])=>({id,route,from,to,label,d,x,y}));

const descriptions = {
  overview:'Choose an automation in the sidebar or a dot for one connection.',
  inbox:'Move Todoist Inbox tasks into Notion.',
  thoughts:'Save Notion thoughts as Markdown in Obsidian.',
  recordings:'Fireflies → Cloudflare R2 → Obsidian (planned) · Manual archive via GitHub Actions',
  transcripts:'Follow a Fireflies transcript through GitHub to Obsidian.',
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
  const g = svg('g',{class:'connection',role:'button',tabindex:0,'aria-label':title,'aria-controls':'commands'});
  const path = svg('path',{d,class:'wire','marker-end':'url(#arrow)'});
  g.append(svg('title',{},title),path,svg('path',{d,class:'hit'}),
    svg('text',{x,y:y+(id==='transcript'?30:-19)},label),
    svg('circle',{cx:x,cy:y,r:21,class:'hit'}),svg('circle',{cx:x,cy:y,r:12,class:'ring'}),
    svg('circle',{cx:x,cy:y,r:5.5,class:'dot'}));
  const choose=()=>select('step-'+id);
  g.addEventListener('click',choose);
  g.addEventListener('keydown',event=>{
    if(event.key==='Enter'||event.key===' '){event.preventDefault();choose()}
  });
  el('map').append(g);
  const button=document.createElement('button');
  button.type='button';
  button.setAttribute('aria-label',title);
  button.setAttribute('aria-controls','commands');
  for(const text of [from,label,to]){
    const span=document.createElement('span');
    span.textContent=text;
    button.append(span);
  }
  button.addEventListener('click',choose);
  el('compact-map').append(button);
  edge.controls=[g,button];
}
for(const [label,[x,y]] of Object.entries(nodes)){
  const group=svg('g',{class:'app',transform:'translate('+x+' '+y+')'});
  group.append(svg('rect',{x:-95,y:-30,width:190,height:60,rx:15}),svg('text',{y:6},label));
  el('map').append(group);
  groups.set(label,group);
}
function render(){
  const key=location.hash.slice(1);
  const step=links.find(edge=>'step-'+edge.id===key);
  const route=step?.route || (Object.hasOwn(descriptions,key)?key:'overview');
  const chain=links.filter(edge=>edge.route===route);
  const chosen=step?[step]:chain;
  const overview=route==='overview';
  const title=overview?'All automations':name(route);
  el('map-title').textContent=step?step.from+' → '+step.to:title;
  el('description').textContent=step&&chain.length>1?
    title+' · Step '+(chain.indexOf(step)+1)+' of '+chain.length+' · '+step.label:descriptions[route];
  document.title=title+' · Parishka';
  for(const a of menu){
    if(a.hash==='#'+route) a.setAttribute('aria-current',step?'location':'page');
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
  for(const [app,g] of groups)g.classList.toggle('active',chosen.some(e=>e.from===app||e.to===app));
  el('selection').textContent=step?title+' · '+step.label:overview?'Overview':title+' · Full automation';
  el('inbox-panel').hidden=route!=='inbox';
  el('archive-panel').hidden=route!=='recordings';
  el('sync-panel').hidden=route!=='thought-sync';
  el('info').hidden=['inbox','recordings','thought-sync'].includes(route);
  el('explanation').textContent=overview?'View the latest Fireflies archive run.':
    step?'This connection is not set up on this dashboard.':'This automation is not set up on this dashboard.';
  el('shortcut').href=overview?'#recordings':step?'#'+route:'#overview';
  el('shortcut').textContent=overview?'Fireflies inventory':step?'Show full automation':'All automations';
  const toggle=el('toggle-map');
  toggle.hidden=route!=='recordings';
  const expand=show=>{
    el('diagram').hidden=!show;
    toggle.setAttribute('aria-expanded',String(show));
    toggle.textContent=show?'Hide flowchart':'Show flowchart';
  };
  expand(route!=='recordings'||Boolean(step));
  toggle.onclick=()=>expand(el('diagram').hidden);
  if(route==='recordings')refreshArchive();
  if(window.matchMedia('(max-width: 900px)').matches){
    const rail=document.querySelector('.rail'), item=rail.querySelector('[aria-current]');
    rail.scrollLeft+=item.getBoundingClientRect().left-(rail.clientWidth-item.offsetWidth)/2;
  }
}
window.addEventListener('hashchange',render);
render();
