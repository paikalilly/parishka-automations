import test from 'node:test';
import assert from 'node:assert/strict';
import {createController} from '../docs/assets/controller.js';
function fixture(count=3){
 let n=count, calls=[];
 const api=async(action,method)=>{
  calls.push({action,method});
  if(action==='preview')return {inbox:n,destination:'Demo',sample:n?[{title:'Example '+n,tasksIncludingSubtasks:1}]:[]};
  n--;return {moved:['id'+n],remaining:n};
 };
 return {calls,api,setCount:v=>n=v};
}
test('preview is read-only and an explicit bounded run moves tasks sequentially',async()=>{
 const f=fixture(),c=createController(f.api,()=>{},{pause:async()=>{}});
 await c.preview();assert.equal(c.state.preview.inbox,3);assert.equal(f.calls.filter(x=>x.method==='POST').length,0);
 await c.run(3);assert.equal(c.state.done,3);assert.equal(c.state.preview.inbox,0);
 assert.equal(f.calls.filter(x=>x.method==='POST').length,3);assert.equal(c.state.reviewRequired,false);
});
test('changed preview halts before any write',async()=>{
 const f=fixture(),c=createController(f.api,()=>{},{pause:async()=>{}});
 await c.preview();f.setCount(4);await c.run(3);
 assert.equal(f.calls.filter(x=>x.method==='POST').length,0);assert.equal(c.state.reviewRequired,true);
});
test('uncertain response does not retry automatically',async()=>{
 const f=fixture();let writes=0;
 const c=createController(async(a,m)=>{if(m==='POST'){writes++;throw Error('Uncertain')}return f.api(a,m)},()=>{},{pause:async()=>{}});
 await c.preview();await c.run(3);assert.equal(writes,1);assert.equal(c.state.reviewRequired,true);await c.run(3);assert.equal(writes,1);
});
test('stop takes effect after the current request',async()=>{
 const f=fixture();let c;
 c=createController(f.api,()=>{if(c.state.done===1&&c.state.running&&!c.state.stopRequested)c.stop()},{pause:async()=>{}});
 await c.preview();await c.run(3);assert.equal(c.state.done,1);assert.equal(c.state.preview.inbox,2);
});
