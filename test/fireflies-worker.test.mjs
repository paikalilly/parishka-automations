import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorker} from '../worker/index.mjs';

test('only the owner can dispatch the fixed Fireflies job with a storage limit', async()=>{
  const host='automations.parishka.com', origin='https://'+host;
  const env={PUBLIC_HOST:host,FIREFLIES_WORKFLOW_TOKEN:'example-only'};
  const calls=[];
  let limit=null, active=false;
  const worker=createWorker({
    authorizeRequest:async req=>{if(!req.headers.get('Cf-Access-Jwt-Assertion'))throw Error()},
    githubFetch:async(url,init)=>{
      calls.push({url,init});
      assert.equal(init.redirect,'error');
      assert.equal(init.headers.Authorization,'Bearer example-only');
      if(url.endsWith('/variables/AUDIO_LIMIT_BYTES'))return Response.json({value:limit});
      if(url.includes('/runs?'))return Response.json({workflow_runs:active?[{status:'queued'}]:[]});
      return Response.json({workflow_run_id:77});
    }
  });
  const headers={Origin:origin,'Cf-Access-Jwt-Assertion':'fixture','X-Automation-Request':'1'};
  const run=(options={})=>worker.fetch(new Request(origin+'/api/fireflies/run',{method:'POST',headers,...options}),env);
  assert.equal((await run({headers:{}})).status,403);
  assert.equal((await run({headers:{...headers,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await run({body:'{}'})).status,400);
  assert.equal((await run({method:'GET'})).status,404);
  assert.equal(calls.length,0);
  assert.equal((await run()).status,409);
  assert.equal(calls.length,1);
  limit='6200000000';
  active=true;
  assert.equal((await run()).status,409);
  active=false;
  const ready=await worker.fetch(new Request(origin+'/api/fireflies/ready',{headers}),env);
  assert.deepEqual(await ready.json(),{ready:true});
  assert.equal(calls.some(c=>c.init.method==='POST'),false);
  const response=await run();
  assert.equal(response.status,202);
  assert.deepEqual(await response.json(),{accepted:true,id:77});
  const posts=calls.filter(c=>c.init.method==='POST');
  assert.equal(posts.length,1);
  assert.equal(posts[0].url,'https://api.github.com/repos/paikalilly/parishka-automations/actions/workflows/fireflies.yml/dispatches');
  assert.deepEqual(JSON.parse(posts[0].init.body),{ref:'main',inputs:{mode:'Copy missing and verify'}});
});
