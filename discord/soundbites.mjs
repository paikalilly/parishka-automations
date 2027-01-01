import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {digest,graphql,valid} from './fireflies.mjs'

const exec=promisify(execFile)
export const clipsPath='vault/assets/audio/fireflies/soundbites'
const fields='id transcript_id name start_time end_time status media_type'
const maxBytes=200000000
const timing=b=>Number.isFinite(b.start_time)&&Number.isFinite(b.end_time)&&
 b.start_time>=0&&b.end_time>b.start_time
// The clip key includes its boundaries. A retimed soundbite never overwrites a previous cut.
const keyOf=b=>digest(JSON.stringify([b.transcript_id,b.id,b.start_time,b.end_time])).slice(0,24)

export async function clipsFor(meetings){
 const lists=new Map(),seen=new Set()
 for(let skip=0;;skip+=50){
  const {bites}=await graphql('query Clips($skip:Int!){bites(mine:true,limit:50,skip:$skip){'+fields+'}}',{skip})
  if(!Array.isArray(bites))throw Error('Incomplete soundbite listing')
  for(const b of bites){
   if(!valid(b.id)||seen.has(b.id)||!b.transcript_id)throw Error('Inconsistent soundbite listing')
   seen.add(b.id)
   if(!meetings.has(b.transcript_id))continue
   if(!lists.has(b.transcript_id))lists.set(b.transcript_id,[])
   lists.get(b.transcript_id).push(b)
  }
  if(bites.length<50)break
 }
 for(const list of lists.values())list.sort((a,b)=>a.start_time-b.start_time)
 return lists
}

export async function clipIndex(root){
 const files=new Map()
 const entries=await fs.readdir(path.join(root,clipsPath),{withFileTypes:true}).catch(e=>{
  if(e.code==='ENOENT')return []
  throw e
 })
 for(const entry of entries){
  const match=/ - ([a-f0-9]{24}) - ([a-f0-9]{32})\.mp3$/.exec(entry.name)
  if(!match||!entry.isFile())continue
  const [,key,hash]=match
  files.set(key,files.has(key)?{duplicate:true}:{file:clipsPath+'/'+entry.name,hash})
 }
 return files
}

// Only request Fireflies-provided clip media. Do not fetch a meeting recording or forward credentials.
const providers=['fireflies.ai','firefliesapp.com','fireflies.com','amazonaws.com','cloudfront.net',
 'storage.googleapis.com','r2.cloudflarestorage.com','r2.dev','googleusercontent.com']
async function download(url,filename){
 const signal=AbortSignal.timeout(120000)
 for(let hop=0;hop<5;hop++){
  const u=new URL(url)
  if(u.protocol!=='https:'||u.username||u.password||u.port||
   !providers.some(p=>u.hostname===p||u.hostname.endsWith('.'+p)))throw Error('Unexpected clip source')
  const res=await fetch(u,{redirect:'manual',signal})
  if([301,302,303,307,308].includes(res.status)&&res.headers.get('location')){
   await res.body?.cancel()
   url=new URL(res.headers.get('location'),u)
   continue
  }
  if(res.status!==200||!res.body||Number(res.headers.get('content-length'))>maxBytes){
   await res.body?.cancel()
   throw Error('Full clip not available')
  }
  const handle=await fs.open(filename,'wx')
  let size=0
  try{
   for await(const chunk of res.body){
    size+=chunk.length
    if(size>maxBytes)throw Error('Clip too large')
    await handle.writeFile(chunk)
   }
  }finally{await handle.close()}
  if(!size)throw Error('Empty clip')
  return
 }
 throw Error('Clip redirect limit')
}
async function mp3(src,b){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bite-'))
 try{
  const input=path.join(dir,'media'),output=path.join(dir,'audio.mp3')
  await download(src,input)
  const options={cwd:dir,timeout:120000,env:{PATH:process.env.PATH,LANG:'C'}}
  const flags=['-v','error','-protocol_whitelist','file','-format_whitelist','mp3,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,aac,flac']
  async function probe(file){
   const {stdout}=await exec('ffprobe',[...flags,'-select_streams','a:0','-show_entries',
    'stream=codec_name,duration:format=duration','-of','json',file],options)
   const info=JSON.parse(stdout),track=info.streams?.[0]
   const duration=Number(track?.duration||info.format?.duration)
   const wanted=b.end_time-b.start_time
   if(!track||!Number.isFinite(duration)||duration<=0||Math.abs(duration-wanted)>Math.max(1,wanted*0.01))
    throw Error('Clip duration mismatch')
   return track.codec_name
  }
  const codec=await probe(input)
  await exec('ffmpeg',['-nostdin','-xerror',...flags,'-i',input,'-map','0:a:0','-map_metadata','-1','-vn',
   ...(codec==='mp3'?['-c:a','copy']:['-c:a','libmp3lame','-b:a','96k']),'-fs',String(maxBytes),output],options)
  if(await probe(output)!=='mp3'||(await fs.stat(output)).size>=maxBytes)throw Error('Invalid MP3')
  await exec('ffmpeg',['-nostdin','-xerror',...flags,'-i',output,'-f','null','-'],options)
  return await fs.readFile(output)
 }finally{
  // Only these two files inside this run's newly allocated temporary directory.
  for(const name of ['media','audio.mp3'])await fs.unlink(path.join(dir,name)).catch(()=>{})
  await fs.rmdir(dir).catch(()=>{})
 }
}
async function fetchClip(b){
 const {bite}=await graphql('query Clip($id:ID!){bite(id:$id){'+fields+' sources{src type}}}',{id:b.id})
 if(!bite||bite.status!=='ready'||keyOf(bite)!==keyOf(b)||!Array.isArray(bite.sources))throw Error('Clip changed')
 const rank=s=>/mp3|mpeg$/i.test(s.type)?0:/audio/i.test(s.type)?1:2
 for(const s of bite.sources.filter(s=>s?.src).sort((a,c)=>rank(a)-rank(c))){
  try{return await mp3(s.src,b)}catch{ /* Try the next rendition of the same clip only. */ }
 }
 throw Error('No complete clip media')
}

export async function getClip(root,index,b,save){
 if(b.status!=='ready'||!timing(b))return {issue:'Clip still processing or unavailable'}
 const key=keyOf(b)
 const found=index.get(key)
 if(found){
  if(found.duplicate)return {issue:'Duplicate clip files'}
  const full=path.join(root,found.file)
  const {size}=await fs.stat(full)
  if(!size||size>maxBytes)return {issue:'Missing or oversized clip'}
  const hash=digest(await fs.readFile(full))
  if(!hash.startsWith(found.hash))return {issue:'Clip file differs from export'}
  return {...found,hash}
 }
 if(!save)return {issue:'Clip not yet exported'}
 const data=await fetchClip(b)
 const hash=digest(data)
 const title=String(b.name||'Soundbite').normalize('NFC').replace(/[^\p{L}\p{N} ,_-]+/gu,' ')
  .trim().slice(0,52).trim()||'Soundbite'
 const file=clipsPath+'/'+title+' - '+key+' - '+hash.slice(0,32)+'.mp3'
 await fs.mkdir(path.join(root,clipsPath),{recursive:true})
 await fs.writeFile(path.join(root,file),data,{flag:'wx'})
 index.set(key,{file,hash})
 return {file,hash,added:true}
}
