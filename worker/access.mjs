/* Cloudflare Access JWT verification. No third-party dependencies.
   Verify signing key, issuer, application audience, expiry and owner identity.
   See Cloudflare's "Validate JWTs" documentation. */
const caches=new Map();
const utf8=new TextDecoder('utf-8',{fatal:true});
function bytes(segment){
  if(typeof segment!=='string'||!segment||!/^[A-Za-z0-9_-]+$/.test(segment))throw Error('Malformed JWT.');
  const padded=segment.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-segment.length%4)%4);
  return Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
}
function parse(segment){return JSON.parse(utf8.decode(bytes(segment)))}
function issuer(config){
  const value=config.ACCESS_TEAM_DOMAIN;
  if(typeof value!=='string'||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/?$/i.test(value))throw Error('Access team domain is not configured.');
  return value.replace(/\/$/,'');
}
async function getKeys(team,fetcher,force=false){
  const cached=caches.get(team);
  if(!force&&cached&&cached.until>Date.now())return cached.keys;
  const response=await fetcher(team+'/cdn-cgi/access/certs',{redirect:'error'});
  if(!response.ok)throw Error('Unable to check Access keys.');
  const data=await response.json();
  if(!Array.isArray(data.keys)||!data.keys.length)throw Error('Invalid Access keys.');
  caches.set(team,{keys:data.keys,until:Date.now()+300000});
  return data.keys;
}
export async function authorize(request,env,fetcher=fetch){
  const team=issuer(env),aud=env.ACCESS_AUD,email=env.ALLOWED_EMAIL;
  if(typeof aud!=='string'||!aud.trim()||aud.startsWith('REPLACE_')||typeof email!=='string'||!email.includes('@')||email.toLowerCase()==='you@example.com')
    throw Error('Access audience/owner is not configured.');
  const token=request.headers.get('Cf-Access-Jwt-Assertion');
  if(!token||token.length>20000)throw Error('Cloudflare Access sign-in is required.');
  const parts=token.split('.');
  if(parts.length!==3)throw Error('Malformed Access token.');
  const [h,p,s]=parts,header=parse(h),claims=parse(p);
  if(header.alg!=='RS256'||typeof header.kid!=='string')throw Error('Invalid Access signing algorithm.');
  let keys=await getKeys(team,fetcher),key=keys.find(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256'));
  if(!key){keys=await getKeys(team,fetcher,true);key=keys.find(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256'))}
  if(!key)throw Error('Unknown Access signing key.');
  const imported=await crypto.subtle.importKey('jwk',key,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  const verified=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',imported,bytes(s),new TextEncoder().encode(h+'.'+p));
  if(!verified)throw Error('Invalid Access signature.');
  const now=Math.floor(Date.now()/1000),audiences=Array.isArray(claims.aud)?claims.aud:[claims.aud];
  if(claims.iss!==team||!audiences.includes(aud)||!Number.isFinite(claims.exp)||claims.exp<=now||(claims.nbf!=null&&(!Number.isFinite(claims.nbf)||claims.nbf>now+30))||
     typeof claims.email!=='string'||claims.email.toLowerCase()!==email.trim().toLowerCase())throw Error('Access token does not authorise this owner and application.');
  return {email:claims.email};
}
export function clearAccessKeyCache(){caches.clear()}
