import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {archive,archiveRoot} from './archive.mjs'
const env=process.env
if(env.GITHUB_ACTIONS!=='true'||!env.RUNNER_TEMP||!env.OBSIDIAN_AUTH_TOKEN||!env.DISCORD_BOT_TOKEN)throw Error('Missing Actions credentials')
const vault='3f74c3b4485ba6dcdad77b547602dbd5'
const cli=fileURLToPath(new URL('node_modules/obsidian-headless/cli.js',import.meta.url))
async function client(){
 const root=await fs.mkdtemp(path.join(env.RUNNER_TEMP,'discord-'))
 const dir=path.join(root,'vault')
 const ob=(...args)=>{
  let result
  try{
   result=execFileSync(process.execPath,[cli,...args,'--path',dir],{cwd:root,encoding:'utf8',timeout:3600000,maxBuffer:64000000,stdio:['ignore','pipe','pipe'],env:{PATH:env.PATH,HOME:root,XDG_CONFIG_HOME:path.join(root,'config'),OBSIDIAN_AUTH_TOKEN:env.OBSIDIAN_AUTH_TOKEN}})
  }catch(e){throw Error('Headless '+args[0]+' failed'+(/password/i.test(String(e.stdout)+String(e.stderr))?' — check OBSIDIAN_VAULT_PASSWORD':''))}
  if(args[0]==='sync'&&!result.includes('Fully synced'))throw Error('Sync incomplete')
  return result
 }
 await fs.mkdir(dir)
 const setup=JSON.parse(ob('sync-setup','--vault',vault,'--json','--device-name','Discord Archive',...(env.OBSIDIAN_VAULT_PASSWORD?['--password',env.OBSIDIAN_VAULT_PASSWORD]:[])))
 if(setup.vaultId!==vault)throw Error('Vault mismatch')
 ob('sync-config','--mode','mirror-remote','--configs','','--file-types','image,audio,video,pdf,unsupported')
 ob('sync')
 return {ob,folder:path.join(dir,archiveRoot)}
}
const first=await client()
await fs.mkdir(first.folder,{recursive:true})
process.chdir(first.folder)
const {changed,expected,removed}=await archive(env.SCOPE)
first.ob('sync-config','--mode','bidirectional')
first.ob('sync')
const verify=await client()
for(const [file,digest] of Object.entries(expected)){
 const bytes=await fs.readFile(path.join(verify.folder,file)).catch(()=>null)
 if(!bytes||createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Remote archive verification failed')
}
for(const file of removed)if(await fs.stat(path.join(verify.folder,file)).catch(()=>null))throw Error('Old path still exists')
console.log('Verified delivery to parishka.')
if(env.GITHUB_OUTPUT)await fs.appendFile(env.GITHUB_OUTPUT,'changed='+changed+'\n')
