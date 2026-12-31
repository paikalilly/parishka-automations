import fs from 'node:fs/promises'
import {posix as path} from 'node:path'
import {createHash} from 'node:crypto'
import {api,guild,identity} from './api.mjs'

export const archiveRoot='archive/discord'
const images='vault/assets/images'
const imageExt=/\.(avif|bmp|gif|heic|heif|ico|jpe?g|jfif|png|apng|svg|tiff?|webp)$/i
const isImage=a=>a.content_type?.startsWith('image/')||imageExt.test(a.filename)
const assetLink=f=>f.image?images+'/'+path.basename(f.path):archiveRoot+'/'+f.path
const assetFile=f=>path.relative(archiveRoot,assetLink(f))
const threadFolder=parent=>parent.path.slice(0,-3)+' threads'
const clean=s=>s.normalize('NFC').replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g,'-').replace(/^[. ]+|[. ]+$/g,'').replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i,'_$&').slice(0,60)||'Untitled'
const stamp=id=>new Date(Number(BigInt(id)>>22n)+1420070400000).toISOString()
const local=t=>new Date(Date.parse(t)+7200000).toISOString().slice(0,-1)+'+02:00'
const day=t=>{
 const d=new Date(local(t).slice(0,10)+'T00:00Z'), th=new Date(d)
 th.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7))
 const week=Math.ceil(((th-Date.UTC(th.getUTCFullYear(),0,1))/86400000+1)/7)
 const fmt=o=>d.toLocaleDateString('en-GB',{timeZone:'UTC',...o})
 return local(t).slice(0,7).replace('-','')+' · '+d.getUTCDate()+' '+['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]+' · '+fmt({weekday:'long'})+' '+String(week).padStart(2,'0')
}
const hash=b=>createHash('sha256').update(b).digest('hex')
const read=async p=>fs.readFile(p).catch(e=>{if(e.code!=='ENOENT')throw e})
const link=(n,id)=>'[['+archiveRoot+'/'+n.path.slice(0,-3)+(id?'#^m'+id:'')+'|'+clean(n.name)+']]'
const location=(folder,name)=>folder?folder+'/'+name:name
const dateLabel=t=>new Date(local(t).slice(0,10)+'T00:00Z').toLocaleDateString('en-GB',{
 timeZone:'UTC',day:'numeric',month:'short',year:'numeric'
})
const authorLabel=s=>s.replace(/([\\*_\[\]~<>#|])/g,'\\$1')
function attachmentName(a){
 const ext=a.filename.match(/\.[a-z0-9]{1,12}$/i)?.[0]||''
 return a.id+'-'+clean(a.filename.slice(0,a.filename.length-ext.length))+ext
}
const order=(a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1
function completeImage(bytes,a){
 if(!a.width||!a.height||bytes.length<45)return false
 if(a.content_type==='image/png'){
  return bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
   bytes.readUInt32BE(16)===a.width&&bytes.readUInt32BE(20)===a.height&&
   bytes.subarray(-12).toString('hex')==='0000000049454e44ae426082'
 }
 if(a.content_type==='image/jpeg')return bytes.readUInt16BE(0)===0xffd8&&bytes.readUInt16BE(bytes.length-2)===0xffd9
 if(a.content_type==='image/webp')return bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length
 return false
}
async function download(url,a){
 let candidate
 for(let attempt=0;attempt<3;attempt++){
  const accept=a.content_type==='image/webp'?'image/webp,image/*;q=0.8,*/*;q=0.5':'*/*'
  const r=await fetch(url,{redirect:'error',headers:{'Accept-Encoding':'identity','Cache-Control':'no-transform',Accept:accept},signal:AbortSignal.timeout(60000)})
  const type=r.headers.get('content-type')?.split(';')[0]
  const size=r.headers.get('content-length')
  const bytes=Buffer.from(await r.arrayBuffer())
  console.log('Attachment response',r.status,type?.replace(/[^a-z0-9+./-]/gi,'').slice(0,48),size,bytes.length,'expected',a.size,a.content_type)
  if(r.status!==200||type==='text/html'&&a.content_type!=='text/html')continue
  if(!r.headers.has('content-encoding')&&size!==null&&Number(size)!==bytes.length)continue
  const pngSource=type==='image/png'&&a.content_type==='image/webp'
  if(bytes.length===a.size&&!pngSource)return {bytes,type}
  // Only accept a size discrepancy for a complete, repeatable original CDN image.
  if(url.hostname!=='cdn.discordapp.com'||(!pngSource&&type!==a.content_type)||Number(size)!==bytes.length||!completeImage(bytes,{...a,content_type:type}))continue
  if(candidate===hash(bytes)){
   console.log('Attachment verified twice against the original CDN despite a metadata size difference')
   return {bytes,type}
  }
  candidate=hash(bytes)
 }
 throw Error('Cannot verify original attachment')
}
async function threads(c){
 const found=[]
 for(const kind of c.type===0?['public','private','joined']:['public']){
  let cursor=''
  while(true){
   const route=kind==='joined'?'users/@me/threads/archived/private':'threads/archived/'+kind
   let page
   try {page=await api('channels/'+c.id+'/'+route+'?limit=100'+cursor)}
   catch(e){
    if(e.status!==403||kind!=='private')throw e
    // End this pagination loop so the next route lists joined private threads.
    console.warn('Limited to joined private threads in '+c.id)
    break
   }
   found.push(...page.threads)
   if(!page.has_more)break
   const last=page.threads.at(-1)
   const next='&before='+encodeURIComponent(kind==='joined'?last.id:last.thread_metadata.archive_timestamp)
   if(next===cursor)throw Error('Thread pagination stalled')
   cursor=next
  }
 }
 return found
}
async function messages(n){
 let downloaded=false
 const ids=Object.keys(n.messages).sort((a,b)=>order({id:a},{id:b}))
 const stop=ids.at(-101)
 let before=''
 while(true){
  const page=await api('channels/'+n.id+'/messages?limit=100'+before)
  for(const m of page){
   if(m.author.id===appId||m.type===6||m.type===21)continue
   const old=n.messages[m.id], files={...old?.files}
   for(const a of m.attachments){
    const url=new URL(a.url)
    if(url.protocol!=='https:'||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname))throw Error('Unexpected attachment host')
    const file=files[a.id]||{path:isImage(a)?attachmentName(a):location(n.folder,attachmentName(a)),image:isImage(a),name:a.filename}
    let bytes=await read(assetFile(file))
    if(bytes&&!files[a.id])throw Error('Attachment destination already occupied')
    if(!bytes){
     console.log('Downloading attachment ('+a.size+' bytes)')
     const source=await download(url,a)
     bytes=source.bytes
     if(!files[a.id]&&source.type==='image/png'&&a.content_type==='image/webp')file.path=file.path.replace(/\.webp$/i,'.png')
     if(files[a.id]&&hash(bytes)!==files[a.id].digest)throw Error('Original attachment changed')
     await fs.mkdir(path.dirname(assetFile(file)),{recursive:true})
     await fs.writeFile(assetFile(file),bytes,{flag:'wx'})
     console.log('Attachment saved')
     downloaded=true
    }
    if(files[a.id]&&hash(bytes)!==files[a.id].digest)throw Error('Attachment mismatch')
    files[a.id]={...file,digest:hash(bytes)}
   }
   n.messages[m.id]={id:m.id,time:m.timestamp,author:m.member?.nick||m.author.global_name||m.author.username,text:m.content,files,reply:m.type===19?m.message_reference?.message_id:undefined,
    thread:m.thread?.id||(m.type===18?m.message_reference?.channel_id:undefined)}
  }
  if(page.length<100||stop&&BigInt(page.at(-1).id)<=BigInt(stop))break
  before='&before='+page.at(-1).id
 }
 return downloaded
}
const appId='1580003084501909548'

// Accept Obsidian's automatic link shortening only when expanding the moved
// targets restores the exact digest of the previously generated document.
async function adoptLayout(db){
 const rewrites=[]
 const moved=new Map()
 for(const n of Object.values(db.notes)){
  if(n.parent){
   const dest=location(threadFolder(db.notes[n.parent]),path.basename(n.path))
   if(dest!==n.path){
    rewrites.push(['[['+path.basename(n.path,'.md')+'|','[['+archiveRoot+'/'+n.path.slice(0,-3)+'|'])
    if(!await read(n.path)&&await read(dest))moved.set(n.path,dest)
   }
  }
  for(const m of Object.values(n.messages))for(const f of Object.values(m.files)){
   if(f.image||!imageExt.test(f.path))continue
   const original=f.path
   const dest={...f,path:path.basename(original),image:true}
   const data=await read(assetFile(dest))
   if(!data||hash(data)!==f.digest)throw Error('Cannot verify relocated image. Existing files left intact.')
   rewrites.push(['![['+dest.path+']]','![['+archiveRoot+'/'+original+']]'])
   Object.assign(f,dest)
  }
 }
 const digests={}
 for(const [old,digest] of Object.entries(db.digests)){
  const target=moved.get(old)||old
  const data=await read(target)
  if(!data&&old==='Discord.md')continue
  if(!data)throw Error('Missing archive note. Stopped before writing.')
  if(hash(data)!==digest){
   let expanded=data.toString('utf8')
   for(const [short,full] of rewrites)expanded=expanded.replaceAll(short,full)
   if(hash(expanded)!==digest)throw Error('Archive note edited outside Discord. Stopped before writing.')
  }
  if(Object.hasOwn(digests,target))throw Error('Conflicting note paths')
  digests[target]=hash(data)
 }
 db.digests=digests
 db.layout=2
}

export async function archive(scope){
 console.log('Reading Discord channels and active threads')
 await identity()
 const channels=await api('guilds/'+guild+'/channels')
 const active=(await api('guilds/'+guild+'/threads/active')).threads
 if(scope!=='all'&&!channels.some(c=>c.id===scope)){
  if(!/^\d{16,20}$/.test(scope))throw Error('Invalid scope')
  const t=await api('channels/'+scope)
  if(t.guild_id!==guild||![10,11,12].includes(t.type))throw Error('Unknown thread')
  scope=t.parent_id
 }
 const selected=channels.filter(c=>[0,2,5,13,15,16].includes(c.type)&&(scope==='all'||c.id===scope))
 if(!selected.length)throw Error('No visible channel')
 const state='Archive state.json', previous=await read(state)
 if(!previous&&(await fs.readdir('.')).length)throw Error('Existing archive has no state. Refusing to overwrite.')
 const db=previous?JSON.parse(previous):{created:new Date().toISOString(),notes:{},digests:{}}
 const notes=db.notes
 const validPath=p=>typeof p==='string'&&!p.includes('\\')&&p.split('/').every(part=>part&&part!=='.'&&part!=='..')
 for(const p of Object.keys(db.digests))if(!validPath(p)||!p.endsWith('.md'))throw Error('Invalid note path')
 for(const n of Object.values(notes)){
  if(!validPath(n.path)||!Object.hasOwn(db.digests,n.path))throw Error('Missing note identity')
  for(const m of Object.values(n.messages))for(const f of Object.values(m.files)){
   if(!validPath(f.path))throw Error('Invalid attachment path')
  }
 }
 const legacy=!!previous&&!db.layout
 if(legacy)await adoptLayout(db)
 else for(const [path,digest] of Object.entries(db.digests)){
  const data=await read(path)
  if(!data||hash(data)!==digest)throw Error('Archive note changed outside Discord. Stopped to retain both copies.')
 }
 db.layout=2
 let restored=false
 const update=async(c,parent,folder)=>{
  console.log(parent?'Reading thread':'Reading channel')
  const n=notes[c.id]??={id:c.id,messages:{}}
  Object.assign(n,{name:c.name,parent,folder})
  if(folder)await fs.mkdir(folder,{recursive:true})
  if(![15,16].includes(c.type)&&await messages(n))restored=true
  console.log('Collected '+Object.keys(n.messages).length+' messages')
  n.synced=new Date().toISOString()
 }
 for(const c of selected){
  const category=channels.find(p=>p.id===c.parent_id&&p.type===4)
  const folder=category?clean(category.name):''
  await update(c,null,folder)
  if([2,13].includes(c.type))continue
  console.log('Reading archived threads')
  const ts=[...active.filter(t=>t.parent_id===c.id),...await threads(c)]
  for(const t of new Map(ts.map(t=>[t.id,t])).values())await update(t,c.id,folder)
 }
 const all=Object.values(notes), taken=new Set(['discord.md']), next={}
 const outputs=new Map()
 for(const n of [...all].sort((a,b)=>Number(!!a.parent)-Number(!!b.parent))){
  if(n.parent)n.folder=threadFolder(notes[n.parent])
  const base=location(n.folder,clean(n.name))
  n.path=base+'.md'
  for(let i=2;taken.has(n.path.toLowerCase());i++)n.path=base+' ('+i+').md'
  taken.add(n.path.toLowerCase())
 }
 const origins=new Map()
 for(const n of all){
  for(const m of Object.values(n.messages)){
   const t=notes[m.thread||m.id]
   if(t?.parent===n.id)origins.set(t.id,m.id)
  }
 }
 for(const n of all){
  const parent=notes[n.parent], children=all.filter(t=>t.parent===n.id)
  let body='---\nchannel_id: "'+(n.parent||n.id)+'"\n'+(parent?'thread_id: "'+n.id+'"\n':'')+'created: '+local(stamp(n.id))+'\n---\n'
  if(parent)body+='↩ '+link(parent,origins.get(n.id))+'\n'
  const entries=Object.values(n.messages).map(m=>({id:m.id,m}))
  // Forum posts and standalone threads can lack a parent message.
  for(const t of children)if(!origins.has(t.id))entries.push({id:t.id,standalone:t})
  for(const {m,standalone} of entries.sort(order)){
   if(standalone){body+='\n'+link(standalone)+'\n';continue}
   const date='[[journal/'+day(m.time)+'|'+dateLabel(m.time)+']]'
   if(m.reply&&n.messages[m.reply])body+='\n↪ [[#^m'+m.reply+'|'+authorLabel(n.messages[m.reply].author)+']]\n'
   body+='\n**'+authorLabel(m.author)+'** '+date+' '+local(m.time).slice(11,16)+' ^m'+m.id+'\n'
   if(m.text)body+='\n'+m.text+'\n'
   for(const f of Object.values(m.files)){
    const embed=/\.(png|webp|gif|jpe?g|bmp|avif|svg|mp3|ogg|m4a|flac|mp4|wav|webm|mov|mkv|pdf)$/i.test(f.path)
    body+='\n'+(embed?'!':'')+'[['+assetLink(f)+(embed?'':'|'+clean(f.name))+']]\n'
   }
   const thread=notes[m.thread||m.id]
   if(thread?.parent===n.id&&origins.get(thread.id)===m.id)body+='\n'+link(thread)+'\n'
  }
  outputs.set(n.path,body)
 }
 for(const [path,body] of outputs){
  if(!db.digests[path]&&await read(path))throw Error('Unmanaged file in destination')
  await fs.mkdir(path.split('/').slice(0,-1).join('/')||'.',{recursive:true})
  next[path]=hash(body)
  if(next[path]!==db.digests[path])await fs.writeFile(path,body)
 }
 const removed=Object.keys(db.digests).filter(p=>!next[p])
 for(const old of removed)await fs.unlink(old)
 // Only on the original layout transition. rmdir cannot remove nonempty folders.
 if(legacy&&scope==='1545165269943582720'){
  const oldRoot=path.relative(archiveRoot,'Discord Archive')
  try{
   await fs.rmdir(oldRoot)
   removed.push(oldRoot)
  }catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e}
 }
 const changed=restored||Object.keys({...db.digests,...next}).some(p=>db.digests[p]!==next[p])
 db.digests=next
 await fs.writeFile(state,JSON.stringify(db))
 const expected={...next,[state]:hash(await read(state))}
 for(const n of all)for(const m of Object.values(n.messages))for(const f of Object.values(m.files))expected[assetFile(f)]=f.digest
 console.log('Archive contains '+all.length+' channel and thread notes.')
 return {changed,expected,removed}
}
