import limits from '../scripts/fireflies_limits.json' with {type:'json'};
const key = 'fireflies_inventory.csv';
const fields = ['id','title','date','fireflies_status','r2_audio','r2_metadata','audio_status',
  'metadata_status','mp3_bytes','json_bytes','mp3_etag','json_etag','audit_result','issue'];
const extra = ['display_name','moved_sast','moved_estimated'];
const parts = [['mp3','r2_audio','audio_status'],['json','r2_metadata','metadata_status']];
class Conflict extends Error {}
function requireMatch(value, message='Archive changed. Refresh and review the pair before retrying.') {
  if (!value) throw new Conflict(message);
}

// The exporter writes Excel-style CSV with a BOM. Preserve unknown columns and embedded newlines.
export function parseCSV(text) {
  const records = [];
  const pattern = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/gy;
  text = text.replace(/^\uFEFF/,'');
  let record = [];
  while (pattern.lastIndex < text.length) {
    const match = pattern.exec(text);
    if (!match) throw Error();
    record.push(match[2] ?? match[1].replaceAll('""','"'));
    if (match[3] !== ',') {
      records.push(record);
      record = [];
    } else if (pattern.lastIndex === text.length) {
      record.push('');
      records.push(record);
    }
  }
  const columns = records.shift();
  if (!columns || new Set(columns).size !== columns.length ||
      !fields.every(k=>columns.includes(k)) || !records.length) throw Error();
  const seen = new Set();
  const rows = records.map(values=>{
    if (values.length !== columns.length) throw Error();
    const r = Object.create(null);
    for (let i=0; i<columns.length; i++) r[columns[i]]=values[i];
    if (!/^[\w-]+$/.test(r.id) || seen.has(r.id)) throw Error();
    seen.add(r.id);
    return r;
  });
  for (const column of extra) if (!columns.includes(column)) columns.push(column);
  return {columns,rows};
}
function encode({columns,rows}) {
  const line = values=>values.map(s=>/[",\r\n]/.test(s)?'"'+s.replaceAll('"','""')+'"':s).join(',')+'\r\n';
  return new TextEncoder().encode('\uFEFF'+line(columns)+rows.map(r=>line(columns.map(k=>r[k]??''))).join(''));
}
async function load(bucket) {
  const csv = await bucket.get(key);
  if (!csv?.body || csv.size > limits.reserveBytes) throw Error();
  const table = parseCSV(await csv.text());
  const files = new Map(), counts = new Map();
  let cursor, used=0;
  do {
    const page = await bucket.list({cursor});
    for (const obj of page.objects) {
      if(!Number.isSafeInteger(obj.size) || obj.size<0)throw Error();
      used+=obj.size;
      const suffix = obj.key.slice(obj.key.lastIndexOf(' - ')+3);
      if (!obj.key.includes(' - ') || !/^[\w-]+\.(mp3|json)$/.test(suffix)) continue;
      files.set(obj.key,obj);
      counts.set(suffix,1+(counts.get(suffix)||0));
    }
    cursor = page.truncated ? page.cursor : undefined;
    if (page.truncated && !cursor) throw Error();
  } while (cursor);
  const remainingBytes=Math.max(0,limits.audioLimitBytes-used-limits.reserveBytes);
  return {...table,files,counts,revision:csv.etag,remainingBytes};
}
function describe(r,table) {
  const issues = new Set((r.issue||'').split(' | ').filter(Boolean));
  const absent = r.fireflies_status !== 'Present';
  if (absent) issues.add('Only in R2 at last check');
  const [audio,meta] = parts.map(([ext,col,status])=>{
    const suffix = r.id+'.'+ext;
    const file = table.files.get(r[col]);
    if (table.counts.get(suffix)>1) issues.add('Duplicate '+ext.toUpperCase());
    if (!file || !file.size || file.etag!==r[ext+'_etag'] || file.size!==Number(r[ext+'_bytes']) ||
        r[status]!=='Complete' || !r[col].endsWith(' - '+suffix)) {
      issues.add(!file ? ext.toUpperCase()+' pending' : 'Check '+ext.toUpperCase()+' in R2');
      return null;
    }
    return file;
  });
  const mark = (flag,known,verified,missing=false)=>verified?'✓✓':
    flag==='Missing'||(!flag && missing)?'0':flag==='Present'||known?'✓':'—';
  const audioMatch = r.audio_bytes_match==='Yes' && !!r.audio_checked;
  const textMatch = k=>r[k]==='Matched' && !!r.text_checked;
  const recording = mark(r.source_recording,audioMatch,audio && audioMatch);
  const transcript = mark(r.source_transcript,textMatch('transcript'),meta && textMatch('transcript'),r.transcript==='Missing');
  const summary = mark(r.source_summary,textMatch('summary'),meta && textMatch('summary'),r.summary==='Missing');
  if (!meta) {
    if (transcript==='0') issues.add('Missing transcript');
    if (summary==='0') issues.add('Missing summary');
  }
  if (!audio && recording==='0') issues.add('Missing recording');
  if (r.playback && r.playback!=='Passed' && !r.issue) issues.add('Check playback');
  if ((![recording,transcript,summary].every(v=>v==='✓✓') || r.audit_result!=='Passed') && !issues.size)
    issues.add('Verification incomplete');
  const pair = audio && meta;
  const moved = pair ? r.moved_sast || new Date(Math.max(+audio.uploaded,+meta.uploaded)).toISOString() : null;
  const validPair = pair && audio.key.slice(0,-4)===meta.key.slice(0,-5) && !/[\/\\]/.test(audio.key)
    && parts.every(([ext])=>table.counts.get(r.id+'.'+ext)===1);
  if (pair && !validPair) issues.add('Check file names');
  return {id:r.id,title:r.display_name || r.title || 'Untitled',date:Number(r.date)||null,absent,
    recording,transcript,summary,moved,estimated:!!moved && (!r.moved_sast || r.moved_estimated==='Yes'),
    issues:[...issues],rename:!!(validPair && issues.size)};
}
async function digest(bucket,obj) {
  const file = await bucket.get(obj.key,{onlyIf:{etagMatches:obj.etag}});
  requireMatch(file?.body && file.size===obj.size);
  const stream = new crypto.DigestStream('SHA-256');
  await file.body.pipeTo(stream);
  return new Uint8Array(await stream.digest);
}
async function copy(bucket,from,to) {
  const file = await bucket.get(from.key,{onlyIf:{etagMatches:from.etag}});
  requireMatch(file?.body && file.size===from.size);
  const saved = await bucket.put(to,file.body,{httpMetadata:file.httpMetadata,customMetadata:file.customMetadata,
    onlyIf:new Headers({'If-None-Match':'*'})});
  requireMatch(saved && saved.size===from.size);
  const [before,after] = await Promise.all([digest(bucket,from),digest(bucket,saved)]);
  requireMatch(before.every((v,i)=>after[i]===v),'Copy verification failed. Both original names were kept.');
  return saved;
}
async function rename(bucket,table,input) {
  requireMatch(input.revision===table.revision);
  const r = table.rows.find(row=>row.id===input.id);
  requireMatch(r);
  const item = describe(r,table);
  requireMatch(item.rename,'Only an anomaly with one intact file pair can be renamed.');
  const stem = input.name+' - '+r.id;
  const original = parts.map(([,col])=>table.files.get(r[col]));
  requireMatch(original.reduce((sum,obj)=>sum+obj.size,0)<=table.remainingBytes,
    'The temporary copies would exceed the audio limit. Both original names were kept.');
  const targets = parts.map(([ext])=>stem+'.'+ext);
  requireMatch(targets.every(t=>!table.files.has(t)),'This name is already in use.');
  const saved = [];
  for (const [i,[ext,col]] of parts.entries()) {
    const result = await copy(bucket,original[i],targets[i]);
    saved.push(result);
    r[col] = result.key;
    r[ext+'_etag'] = result.etag;
  }
  r.display_name = input.name;
  r.moved_sast = item.moved;
  r.moved_estimated = item.estimated?'Yes':'';
  const csv = encode(table);
  requireMatch(csv.byteLength<=limits.reserveBytes);
  const updated = await bucket.put(key,csv,{onlyIf:{etagMatches:table.revision},
    httpMetadata:{contentType:'text/csv; charset=utf-8',cacheControl:'private, no-store'}});
  requireMatch(updated);
  const read = await bucket.get(key,{onlyIf:{etagMatches:updated.etag}});
  requireMatch(read?.body && read.size===csv.byteLength);
  const bytes = new Uint8Array(await read.arrayBuffer());
  requireMatch(csv.every((v,i)=>bytes[i]===v));
  // No caller-supplied deletion keys. Check both versions again before retiring the old names.
  await Promise.all([...original,...saved,updated].map(async obj=>{
    const check = await bucket.head(obj.key);
    requireMatch(check && check.version===obj.version && check.etag===obj.etag && check.size===obj.size);
  }));
  await bucket.delete(original.map(obj=>obj.key));
  for (const obj of original) requireMatch(!(await bucket.head(obj.key)));
}
export async function inventoryRequest(request,bucket,json) {
  if (!bucket) return json({error:'Archive unavailable.'},503);
  const write = request.method==='POST';
  let input;
  if (write) {
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'') || !request.body)
      return json({error:'Invalid request.'},400);
    try {
      const buffer = new Uint8Array(2048);
      let length = 0;
      for await (const chunk of request.body) {
        if (length+chunk.length>buffer.length) return json({error:'Invalid request.'},400);
        buffer.set(chunk,length);
        length+=chunk.length;
      }
      input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length)));
    } catch {}
    const name = input?.name;
    if (input?.confirm!==true || typeof name!=='string' || name!==name.trim() || !name || name.length>140 ||
        /[<>:"/\\|?*\x00-\x1f\x7f]|^[.=+@-]|[.]$|\.(mp3|json)$/i.test(name))
      return json({error:'Enter a plain file name without a path, ID or extension.'},400);
  }
  try {
    const table = await load(bucket);
    if (write) {
      await rename(bucket,table,input);
      return json({renamed:true});
    }
    const rows = table.rows.map(r=>describe(r,table)).sort((a,b)=>b.date-a.date);
    return json({rows,revision:table.revision,through:table.rows[0].last_success || null,
      limitBytes:limits.audioLimitBytes,remainingBytes:table.remainingBytes,
      scanned:table.rows.reduce((s,r)=>r.inventory_sast>s?r.inventory_sast:s,'')});
  } catch (error) {
    if (error instanceof Conflict) return json({error:error.message},409);
    return json({error:write?'Rename unconfirmed. Refresh and check both names in R2.':'Inventory unavailable. Try refreshing.'},502);
  }
}
