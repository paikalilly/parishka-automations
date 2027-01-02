import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {archive,archiveRoot} from './archive.mjs'
const env=process.env
const textOnly=env.SCOPE==='fireflies'
const tool=['anomalies','review','soundbites'].includes(env.SCOPE)
const fireflies=textOnly||tool
if(fireflies&&!env.FIREFLIES_API_KEY)throw Error('Missing Fireflies credential')
if(env.GITHUB_ACTIONS!=='true'||!env.RUNNER_TEMP||!env.OBSIDIAN_AUTH_TOKEN||!env.DISCORD_BOT_TOKEN)throw Error('Missing Actions credentials')
const vault='3f74c3b4485ba6dcdad77b547602dbd5'
// The superseded root can still contain remote-only state from the first importer.
// Ignore the entire subtree on every client, including during uploads.
const retiredRoot='Discord Archive'
const excluded=fireflies?[retiredRoot,'vault/assets/audio/fireflies/backlog']:[retiredRoot]
const cli=fileURLToPath(new URL('node_modules/obsidian-headless/cli.js',import.meta.url))
async function client(phase){
 console.log(phase+' — connecting to parishka')
 const root=await fs.mkdtemp(path.join(env.RUNNER_TEMP,'discord-'))
 const dir=path.join(root,'vault')
 const options={cwd:root,stdio:['ignore','pipe','pipe'],env:{PATH:env.PATH,HOME:root,XDG_CONFIG_HOME:path.join(root,'config'),OBSIDIAN_AUTH_TOKEN:env.OBSIDIAN_AUTH_TOKEN}}
 const ob=(...args)=>{
  let result
  try{
   result=execFileSync(process.execPath,[cli,...args,'--path',dir],{...options,encoding:'utf8',timeout:60000})
  }catch(e){throw Error('Headless '+args[0]+' failed'+(/password/i.test(String(e.stdout)+String(e.stderr))?' — check OBSIDIAN_VAULT_PASSWORD':''))}
  return result
 }
 const configure=mode=>{
  ob('sync-config','--mode',mode,'--excluded-folders',excluded.join(','),
   '--configs','','--file-types',textOnly?'':tool?'audio':'image,audio,video,pdf,unsupported')
  const config=JSON.parse(ob('sync-config','--json'))
  if(config.vaultId!==vault||config.syncMode!==mode||
     config.excludedFolders?.length!==excluded.length||!excluded.every(s=>config.excludedFolders.includes(s))){
   throw Error('Headless Sync did not retain the required folder exclusion. Stopped before sync.')
  }
 }
 const sync=label=>new Promise((resolve,reject)=>{
  console.log(label+' — starting Headless Sync')
  const child=spawn(process.execPath,[cli,'sync','--path',dir],options)
  let last='',complete=false,progress=Date.now(),count=0
  let disconnectTimer
  for(const stream of [child.stdout,child.stderr]){
   createInterface({input:stream}).on('line',line=>{
    const stage=line.match(/Fully synced|Upload complete|Uploading file|Downloaded|Downloading|Connecting|Disconnected from server|Removing local-only|Restoring|Reverting|Rejected server change|Merge failed|Retrying|Error|quota exceeded|file too large/i)?.[0]
    if(!stage)return
    if(stage==='Fully synced')complete=true
    if(stage==='Disconnected from server'&&!complete&&label!=='Archive upload'){
     clearTimeout(disconnectTimer)
     disconnectTimer=setTimeout(()=>{if(!complete&&last===stage)child.kill('SIGKILL')},5000)
    }
    if(/complete|Downloaded|Fully synced/i.test(stage))progress=Date.now()
    if(count++<10||count%1000===0)console.log(label+' — '+stage)
    last=stage
   })
  }
  const watchdog=setInterval(()=>{
   console.log(label+' — last event: '+(last||'waiting for connection'))
   if(Date.now()-progress>180000)child.kill('SIGKILL')
  },30000)
  child.on('error',()=>{clearInterval(watchdog);reject(Error(label+' could not start'))})
  child.on('close',code=>{
   clearInterval(watchdog)
   clearTimeout(disconnectTimer)
   if(code!==0||!complete)return reject(Error(label+' incomplete ('+(last||'no events')+')'))
   console.log(label+' complete')
   resolve()
  })
 })
 await fs.mkdir(dir)
 const setup=JSON.parse(ob('sync-setup','--vault',vault,'--json','--device-name','Discord import',...(env.OBSIDIAN_VAULT_PASSWORD?['--password',env.OBSIDIAN_VAULT_PASSWORD]:[])))
 if(setup.vaultId!==vault)throw Error('Vault mismatch')
 configure('pull-only')
 for(let attempt=1;attempt<=3;attempt++){
  try{await sync(phase);break}
  catch(e){
   if(attempt===3||!e.message.includes('Disconnected from server'))throw e
   console.log(phase+' — reconnecting read-only client')
  }
 }
 return {configure,sync,folder:fireflies?dir:path.join(dir,archiveRoot)}
}
const until=Date.now()
const first=await client('Vault download')
await fs.mkdir(first.folder,{recursive:true})
process.chdir(first.folder)
async function deliverMeetings(){
 try{
  if(tool)return await (await import('./review.mjs')).runMeetingTool(first.folder,env.SCOPE)
  return await (await import('./fireflies.mjs')).importMeetings(first.folder)
 }
 catch(e){
  // The Actions log is public. Filesystem exceptions can contain meeting titles.
  const status=String(e.message).match(/^Fireflies HTTP \d{3}$/)
  throw Error(status?.[0]||'Could not read Fireflies or prepare the archive. No vault upload attempted.')
 }
}
const {changed,expected,removed,pending=false,report,confirm,appended=[]}=fireflies?await deliverMeetings():await archive(env.SCOPE,until)
if(changed){
 if(tool&&env.SCOPE!=='soundbites')throw Error('Review is read-only')
 first.configure('bidirectional')
 await first.sync('Archive upload')
}
const verify=!changed?first:await client('Independent download')
// Check only the newly appended text and the assets from this run.
for(const [file,size,digest] of appended){
 const bytes=await fs.readFile(path.join(verify.folder,file)).catch(()=>null)
 if(!bytes||bytes.length<size||createHash('sha256').update(bytes.subarray(-size)).digest('hex')!==digest)throw Error('Could not verify the new messages')
}
const filesToVerify=Array.isArray(expected)?expected:Object.entries(expected)
for(const [file,digest] of filesToVerify){
 const bytes=await fs.readFile(path.join(verify.folder,file)).catch(()=>null)
 if(!bytes||createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Remote archive verification failed')
}
for(const file of removed)if(await fs.stat(path.join(verify.folder,file)).catch(()=>null))throw Error('Old path still exists')
if(confirm)await confirm()
console.log('Verified delivery to parishka.')
if(report){
 try{await (await import('./report.mjs')).sendReport(report)}
 catch{throw Error('Could not return the private Discord report. No report data is logged.')}
}
if(env.GITHUB_OUTPUT)await fs.appendFile(env.GITHUB_OUTPUT,'changed='+changed+'\npending='+pending+'\n')
