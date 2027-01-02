import fs from 'node:fs/promises'
import {posix as path} from 'node:path'
import {createHash} from 'node:crypto'

const digest=b=>createHash('sha256').update(b).digest('hex')
export const local=t=>new Date(Date.parse(t)+7200000).toISOString().slice(0,-1)+'+02:00'
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const shift=(date,days)=>new Date(date.getTime()+days*86400000)
const format=(date,options)=>date.toLocaleDateString('en-GB',{timeZone:'UTC',...options})

// Represent the SAST calendar date at UTC midnight for arithmetic. The
// Thursday determines the ISO week year, even in late December / early January.
function calendar(date){
 const monday=shift(date,1-(date.getUTCDay()||7))
 const thursday=shift(monday,3),year=thursday.getUTCFullYear()
 const week=Math.ceil(((thursday-Date.UTC(year,0,1))/86400000+1)/7)
 const ww=String(week).padStart(2,'0')
 const month=date.toISOString().slice(0,7).replace('-','')
 const name=month+' · '+date.getUTCDate()+' '+months[date.getUTCMonth()]+' · '+format(date,{weekday:'long'})+' '+ww
 return {name,monday,year,week,ww}
}
const civil=t=>new Date(local(t).slice(0,10)+'T00:00Z')
export const day=t=>calendar(civil(t)).name

function navigation(date){
 const {monday,week,year}=calendar(date)
 const sunday=shift(monday,6)
 const long=d=>format(d,{day:'numeric',month:'long'})
 const start=monday.getUTCMonth()===sunday.getUTCMonth()?monday.getUTCDate():long(monday)
 const weekly=year+' week '+week+'. '+start+'–'+long(sunday)
 return '← [['+calendar(shift(date,-1)).name+'|Previous day]] · [['+weekly+'|Week '+week+']] · [['+calendar(shift(date,1)).name+'|Next day]] →'
}

// Headless Sync does not execute Templater. Read the vault template and
// render its recognised expressions only. Never execute vault JavaScript.
const navDigest='40040a6fc3097e815a6eb1d37ab14320648fcbaed7dc98cb252a23037f8b9306'
function render(template,date){
 const {year,ww}=calendar(date)
 const now=local(new Date().toISOString()).slice(0,16).replace('T',' ')
 const fields=new Map([
  ['tp.file.creation_date("YYYY-MM-DD HH:mm")',now],
  ['tp.file.last_modified_date("YYYY-MM-DD HH:mm")',now],
  ['tp.date.now("GGGG")',String(year)],
  ['tp.date.now("WW")',ww]
 ])
 const text=template.replace(/<%[\s\S]*?%>/g,token=>{
  if(token.startsWith('<%*')&&digest(token)===navDigest)return navigation(date)
  const result=fields.get(token.slice(2,-2).trim())
  if(result===undefined)throw Error('Daily note template has an unrecognised Templater command. No upload attempted.')
  return result
 })
 if(!text.trim()||text.includes('<%'))throw Error('Daily note template is empty or incomplete. No upload attempted.')
 return text
}

async function findNote(root,name){
 const candidates=['03 journal','journal'].map(folder=>path.join(root,folder,name+'.md'))
 const found=[]
 for(const file of candidates){
  const info=await fs.stat(file).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(info)found.push(file)
 }
 if(found.length>1)throw Error('Daily note exists in both journal folders. No upload attempted.')
 return {file:found[0]??candidates[0],exists:found.length===1}
}

// Paths are relative to the same archive directory used for upload verification.
export async function appendDaily(archiveRoot,writing,appended){
 const root=path.relative(archiveRoot,'.')
 const groups=new Map()
 for(const {time,text} of writing){
  const name=day(time)
  if(!groups.has(name))groups.set(name,{date:civil(time),parts:[]})
  groups.get(name).parts.push(text)
 }
 let template
 for(const [name,{date,parts}] of groups){
  const {file,exists}=await findNote(root,name)
  let prefix='\n\n'
  if(!exists){
   template??=(await fs.readFile(path.join(root,'vault/templates/daily note.md'),'utf8')).replace(/\r\n?/g,'\n')
   prefix=render(template,date).replace(/\n+$/,'')+'\n\n'
   await fs.mkdir(path.dirname(file),{recursive:true})
  }
  const bytes=Buffer.from(prefix+parts.join('\n\n')+'\n')
  if(exists)await fs.appendFile(file,bytes)
  else await fs.writeFile(file,bytes,{flag:'wx'})
  appended.push([file,bytes.length,digest(bytes)])
 }
}
