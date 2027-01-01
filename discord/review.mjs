import path from 'node:path'
import fs from 'node:fs/promises'
import {firefliesLaunch} from './api.mjs'
import {digest,folder,indexVault,meetings,render,stamp} from './fireflies.mjs'
import {clipIndex,clipsFor,getClip} from './soundbites.mjs'

const normal=s=>s.replaceAll('\r\n','\n').trim()
function noteIssue(root,n){
 if(!n)return 'Sync text first'
 if(n.duplicate)return 'More than one note has this meeting ID'
 if(path.dirname(n.file)!==path.join(root,folder))return 'Note outside the Fireflies folder'
 if(!n.text.includes('\n### Transcript')||!n.text.includes('\n### Fireflies summary'))return 'Note format needs review'
 return ''
}

function compare(root,known,t,ms){
 const n=known.get(t.id)
 const problem=noteIssue(root,n)
 if(problem)return problem
 if(n.pending)return 'Summary pending in Obsidian'
 let source
 try{source=render(t,ms)}catch{return 'Source needs review'}
 if(!source)return 'Transcript unavailable in Fireflies'
 if(!source.summary)return 'Summary unavailable in Fireflies'
 const body=normal(source.note).split('\n### Transcript\n').slice(1).join('\n### Transcript\n')
 const saved=normal(n.text)
 if(!saved.includes('### Fireflies summary\n\n'+source.summary+'\n'))return 'Summary differs from Fireflies'
 if(!body.trim()||!saved.includes('### Transcript\n'+body))return 'Transcript differs from Fireflies'
 return ''
}

function attach(text,blocks){
 const eol=text.includes('\r\n')?'\r\n':'\n'
 const marker=eol+'### Transcript'+eol
 if(!text.includes(marker))return null
 const section=text.includes(eol+'### Soundbites'+eol)?'':'### Soundbites\n\n'
 return text.replace(marker,()=>eol+(section+blocks.join('\n\n')+'\n\n').replaceAll('\n',eol)+marker.slice(eol.length))
}

export async function runMeetingTool(root,scope){
 if(!['anomalies','review','soundbites'].includes(scope))throw Error('Unknown meeting action')
 const save=scope==='soundbites'
 const start=await firefliesLaunch()
 const known=await indexVault(root)
 const current=await meetings(start,save?undefined:(t,ms)=>compare(root,known,t,ms))
 const clips=current.size?await clipsFor(current):new Map()
 const files=await clipIndex(root)
 const expected=new Map(),rows=[]
 let exported=0,linked=0,total=0
 for(const [id,{ms,title,issue}] of current){
  const list=clips.get(id)||[]
  if(save&&!list.length)continue
  total+=list.length
  const n=known.get(id)
  const problems=new Set()
  if(issue)problems.add(issue)
  const blocked=noteIssue(root,n)
  if(save&&blocked)problems.add(blocked)
  const blocks=[]
  for(const b of list){
   let clip
   try{clip=await getClip(root,files,b,save)}
   catch{problems.add('Could not save or verify clip');continue}
   if(clip.issue){problems.add(clip.issue);continue}
   if(clip.added)exported++
   if(save)expected.set(clip.file,clip.hash)
   if(blocked)continue
   const embed='![['+clip.file+']]'
   if(normal(n.text).split('\n').some(line=>line.trim()===embed))continue
   if(!save){problems.add('Clip not embedded');continue}
   const title=path.basename(clip.file).split(' - ').slice(0,-2).join(' - ')
   blocks.push('**'+title+'** · '+stamp(b.start_time)+'–'+stamp(b.end_time)+'\n'+embed)
  }
  if(save&&blocks.length){
   const note=attach(n.text,blocks)
   if(!note)problems.add('Transcript heading needs review')
   else{
    await fs.writeFile(n.file,note)
    expected.set(path.relative(root,n.file),digest(note))
    linked+=blocks.length
   }
  }
  // Review only. A matching note never authorises removing a meeting.
  if(scope==='review'?!problems.size:problems.size>0){
   rows.push({id,ms,title:String(title).slice(0,100),clips:list.length,reason:[...problems].join(' · ').slice(0,170)})
  }
 }
 rows.sort((a,b)=>b.ms-a.ms||a.id.localeCompare(b.id))
 return {changed:!!(exported||linked),expected:[...expected],removed:[],pending:save&&!!rows.length,
  report:{scope,rows,meetings:current.size,exported,linked,total}}
}
