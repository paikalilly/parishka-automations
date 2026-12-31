import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inventoryRequest} from '../worker/inventory.mjs';
import {createSite} from '../worker/site.mjs';

// Emulate the streaming hash in Node. No network, accounts or real meetings.
crypto.DigestStream ??= class extends WritableStream {
  constructor() {
    const hash=createHash('sha256');
    super({write:chunk=>hash.update(chunk)});
    Object.defineProperty(this,'digest',{get:()=>hash.digest()});
  }
};
const key='fireflies_inventory.csv', url='https://example.test/api/fireflies/';
function fixture(fault) {
  const records=new Map();
  const add=(key,body)=>{
    const bytes=Buffer.from(body);
    const etag=createHash('sha256').update(bytes).digest('hex');
    const obj={key,size:bytes.length,etag,version:etag,uploaded:new Date(10000),bytes};
    records.set(key,obj);
    return obj;
  };
  const mp3=add('Demo - A.mp3','abc'), meta=add('Demo - A.json','{}');
  const fields='id,title,date,fireflies_status,r2_audio,r2_metadata,audio_status,metadata_status,mp3_bytes,json_bytes,mp3_etag,json_etag,audit_result,issue,audio_checked,audio_bytes_match,text_checked,transcript,summary';
  const row=['A','"Demo, ""quoted""\ntext"','4000','Present',mp3.key,meta.key,'Complete','Complete',3,2,mp3.etag,meta.etag,'Review','Missing summary','yes','Yes','yes','Matched','Missing'];
  const csv=add(key,'\uFEFF'+fields+'\r\n'+row.join(',')+'\r\n');
  const bucket={
    list:async()=>({objects:[...records.values()]}),
    head:async k=>records.get(k),
    get:async(k,opts)=>{
      const file=records.get(k);
      if(opts && file.etag!==opts.onlyIf.etagMatches)return null;
      const body=new Response(file.bytes);
      return {...file,body:body.body,text:()=>body.text(),arrayBuffer:()=>body.arrayBuffer()};
    },
    put:async(k,body,{onlyIf})=>{
      if(k===key) {
        if(fault==='concurrent' || onlyIf.etagMatches!==records.get(k).etag)return null;
        return add(k,body);
      }
      assert.equal(onlyIf.get('If-None-Match'),'*');
      assert.ok(!records.has(k));
      if(fault==='collision' && k.endsWith('.json'))return null;
      return add(k,fault==='corruption' && k.endsWith('.mp3')?'xyz':await new Response(body).arrayBuffer());
    },
    delete:async keys=>{
      assert.deepEqual(keys,[mp3.key,meta.key]);
      assert.notEqual(records.get(key).etag,csv.etag);
      for(const k of keys)records.delete(k);
    }
  };
  const invoke=req=>inventoryRequest(req,bucket,(data,status=200)=>({data,status}));
  const read=()=>invoke(new Request(url+'inventory'));
  const rename=input=>invoke(new Request(url+'rename',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id:'A',revision:csv.etag,name:'Saved',confirm:true,...input})}));
  return {records,read,rename};
}
test('PIN required even for the inventory, no separate deletion route',async()=>{
  const site=createSite(),env={PUBLIC_HOST:'example.test'};
  for(const action of ['inventory','rename','delete']){
    const req=new Request(url+action,{method:action==='inventory'?'GET':'POST'});
    assert.equal((await site.fetch(req,env)).status,action==='delete'?404:401);
  }
});
test('the limit includes every object and space for temporary copies and reports',async()=>{
  const {read,rename,records}=fixture();
  const {data}=await read();
  assert.equal(data.limitBytes,6200000000);
  assert.equal(data.remainingBytes,6200000000-2000000-5-records.get(key).size);
  records.set('other',{key:'other',size:data.remainingBytes-4});
  assert.equal((await read()).data.remainingBytes,4);
  assert.equal((await rename()).status,409);
  assert.equal(records.size,4);
  assert.ok(records.has('Demo - A.mp3') && records.has('Demo - A.json'));
});
test('only a confirmed anomaly can change both names, retaining evidence',async()=>{
  const {read,rename,records}=fixture();
  const [before]=(await read()).data.rows;
  assert.equal(before.title,'Demo, "quoted"\ntext');
  assert.equal((await rename({confirm:false})).status,400);
  assert.equal((await rename({name:'../Other'})).status,400);
  assert.equal((await rename({revision:'stale'})).status,409);
  assert.equal((await rename()).status,200);
  const [after]=(await read()).data.rows;
  assert.deepEqual(after,{...before,title:'Saved'});
  assert.equal(after.recording,'✓✓');
  assert.equal(after.summary,'0');
  assert.equal(records.get('Saved - A.mp3').bytes.toString(),'abc');
  assert.equal(records.get('Saved - A.json').bytes.toString(),'{}');
  assert.equal(records.size,3);
});
for(const fault of ['concurrent','collision','corruption'])test(fault+' leaves both originals intact',async()=>{
  const {rename,records}=fixture(fault);
  const csv=records.get(key);
  assert.equal((await rename()).status,409);
  assert.equal(records.get(key),csv);
  assert.equal(records.get('Demo - A.mp3').bytes.toString(),'abc');
  assert.equal(records.get('Demo - A.json').bytes.toString(),'{}');
});
