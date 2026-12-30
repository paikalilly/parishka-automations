/* Local preview only. No credentials, live fetches or external writes. */
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
const root=resolve(import.meta.dirname,'../docs');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.ttf':'font/ttf','.txt':'text/plain'};
const demo=[
 {id:'demo-1',title:'Example: archive meeting notes',tasksIncludingSubtasks:1},
 {id:'demo-2',title:'Example: review captured ideas',tasksIncludingSubtasks:1},
 {id:'demo-3',title:'Example: prepare a reference list',tasksIncludingSubtasks:1},
 {id:'demo-4',title:'Example: organise project materials',tasksIncludingSubtasks:1}
];
const data=[...demo];const port=4173;
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value))};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost:'+port);
  if(url.pathname==='/api/inbox/preview'&&req.method==='GET')return json(res,200,{inbox:data.length,destination:'Example destination (demo)',sample:data.slice(0,3)});
  if(url.pathname==='/api/inbox/import'&&req.method==='POST'){
    if(req.headers['x-automation-request']!=='1'||!['http://localhost:'+port,'http://127.0.0.1:'+port].includes(req.headers.origin))return json(res,403,{error:'Local preview requests only.'});
    if(!data.length)return json(res,409,{error:'Demo Inbox is empty.'});
    const moved=data.shift();return json(res,200,{moved:[moved.id],remaining:data.length});
  }
  if(req.method!=='GET')return json(res,404,{error:'Unknown route'});
  try{
    const pathname=decodeURIComponent(url.pathname),file=resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
    if(!file.startsWith(root+sep))return json(res,403,{error:'Forbidden'});
    const content=await readFile(file);res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cache-Control':'no-store'});res.end(content);
  }catch{return json(res,404,{error:'File not found'});}
});
server.listen(port,'127.0.0.1',()=>console.log('Offline demo: http://127.0.0.1:'+port+' — no live integrations.'));
