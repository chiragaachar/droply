import { createHmac, randomBytes, randomInt } from 'node:crypto';

const CHUNK = 720000;
const MAX = 50_000_000;
const DEFAULT_MINUTES = 5;
const MAX_MINUTES = 30;
const MAX_WORDS = 1_000_000;
const TEXT_CHUNK = 240_000;
const prefix = 'droply:v1:';
const uid = () => randomBytes(24).toString('hex');
const endpoint = () => process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const credential = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new Problem(status, message); };
function lifetime(minutes) {
  if (!Number.isInteger(minutes) || minutes < DEFAULT_MINUTES || minutes > MAX_MINUTES) {
    fail(400,'Choose a lifetime between 5 and 30 minutes.');
  }
  return minutes;
}
async function redis(...command) {
  const response = await fetch(endpoint(), {
    method: 'POST', headers: {Authorization: 'Bearer ' + credential(), 'Content-Type': 'application/json'},
    body: JSON.stringify(command), signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error('Storage unavailable');
  const data = await response.json();
  if (data.error) throw new Error('Storage command failed');
  return data.result;
}
async function limit(req, bucket, count, seconds) {
  const ip = (req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
  const hash = createHmac('sha256', credential()).update(ip).digest('hex').slice(0,32);
  const used = await redis('EVAL', "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n", 1, prefix+'rate:'+bucket+':'+hash, seconds);
  if (used > count) fail(429, 'Too many attempts. Try again in a few minutes.');
}
const validId = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const gone = () => fail(404, 'This drop was not found. Check the code or ask the sender for a fresh drop.');
function manifest(body) {
  if (!Array.isArray(body.files) || body.files.length > 20) fail(400,'Use up to 20 files.');
  const text = body.text ?? '';
  const textChunks = body.textChunks ?? 0;
  if (!Number.isSafeInteger(textChunks) || textChunks < 0 || textChunks > 2048) fail(400,'Invalid text upload size.');
  if (typeof text !== 'string' || text.length > TEXT_CHUNK || (text && textChunks)) fail(400,'Send long text in chunks.');
  const files = body.files.map(file => {
    if (!file || typeof file.name !== 'string' || !file.name.trim() || file.name.length > 255 || !Number.isSafeInteger(file.size) || file.size < 0) fail(400, 'Invalid file details.');
    return { name:file.name.replace(/[\x00-\x1f\x7f/\\]/g,'_'), size:file.size };
  });
  const size = files.reduce((sum,item) => sum + item.size,0);
  if (size > MAX) fail(413,'Files can total up to 50 MB per drop.');
  if (!files.length && !text.trim() && !textChunks) fail(400,'Add a file or some text first.');
  return {files, text, size, textChunks, chunks:Math.ceil(size/CHUNK)+textChunks};
}
// Each upload is private until every chunk exists and the code is reserved atomically.
const commit = `
local raw=redis.call('GET',KEYS[1])
if not raw then return 'gone' end
local m=cjson.decode(raw)
if m.owner~=ARGV[1] then return 'gone' end
if m.code then return raw end
for i=0,m.chunks-1 do
  if redis.call('EXISTS',KEYS[1]..':'..i)==0 then return 'incomplete' end
end
if (m.textChunks or 0)>0 then
  local total=0
  local previousEndsWord=false
  for i=m.chunks-m.textChunks,m.chunks-1 do
    local packed=tonumber(redis.call('HGET',KEYS[1]..':words',i))
    if not packed then return 'incomplete' end
    total=total+math.floor(packed/4)
    if previousEndsWord and packed%4>=2 then total=total-1 end
    previousEndsWord=packed%2==1
  end
  if total>tonumber(ARGV[6]) then return 'overlimit' end
  if total==0 and #m.files==0 then return 'empty' end
  m.words=total
end
if not redis.call('SET',KEYS[2],ARGV[2],'EX',ARGV[4],'NX') then return 'collision' end
m.code=ARGV[3]
m.createdAt=tonumber(ARGV[5])
m.expires=m.createdAt+tonumber(ARGV[4])*1000
local updated=cjson.encode(m)
redis.call('SET',KEYS[1],updated,'EX',ARGV[4])
for i=0,m.chunks-1 do redis.call('EXPIRE',KEYS[1]..':'..i,ARGV[4]) end
redis.call('DEL',KEYS[1]..':words')
return updated`;
const put = `
local raw=redis.call('GET',KEYS[1])
if not raw then return 0 end
local m=cjson.decode(raw)
if m.code or m.owner~=ARGV[1] then return 0 end
local ttl=math.max(1,redis.call('PTTL',KEYS[1]))
redis.call('SET',KEYS[2],ARGV[2],'PX',ttl)
if ARGV[3] then
  redis.call('HSET',KEYS[1]..':words',ARGV[3],ARGV[4])
  redis.call('PEXPIRE',KEYS[1]..':words',ttl)
end
return 1`;
// Absolute deadlines make concurrent and retried extensions monotonic and idempotent.
const extend = `
local raw=redis.call('GET',KEYS[1])
if not raw then return 0 end
local m=cjson.decode(raw)
if not m.code or m.owner~=ARGV[1] or tonumber(ARGV[2])>=m.expires then return 0 end
local codeKey=ARGV[3]..m.code
if redis.call('GET',codeKey)~=ARGV[4] then return 0 end
-- Older drops already have their full 30-minute lifetime.
if not m.createdAt then return m.expires end
local target=m.createdAt+tonumber(ARGV[5])*60000
if target<=m.expires then return m.expires end
for i=0,m.chunks-1 do
  if redis.call('EXISTS',KEYS[1]..':'..i)==0 then return 0 end
end
m.expires=target
redis.call('SET',KEYS[1],cjson.encode(m))
redis.call('PEXPIREAT',KEYS[1],target)
redis.call('PEXPIREAT',codeKey,target)
for i=0,m.chunks-1 do redis.call('PEXPIREAT',KEYS[1]..':'..i,target) end
return target`;
const revoke = `
local raw=redis.call('GET',KEYS[1])
if not raw then return 1 end
local m=cjson.decode(raw)
if m.owner~=ARGV[1] then return 0 end
if m.code and redis.call('GET',ARGV[2]..m.code)==ARGV[3] then redis.call('DEL',ARGV[2]..m.code) end
for i=0,m.chunks-1 do redis.call('DEL',KEYS[1]..':'..i) end
redis.call('DEL',KEYS[1],KEYS[1]..':words')
return 1`;
export default async function handler(req,res) {
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  try {
    if (req.method !== 'POST') {res.setHeader('Allow','POST');fail(405,'Use POST.');}
    if (!(req.headers['content-type'] || '').startsWith('application/json')) fail(415,'Use JSON.');
    if (!endpoint() || !credential()) fail(503,'Storage is being connected. Please try again later.');
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!b || typeof b !== 'object') fail(400,'Invalid request.');
    if (b.action === 'start') {
      const m = manifest(b);
      await limit(req,'create',12,600);
      const id=uid(), owner=uid();
      await redis('SET',prefix+id,JSON.stringify({...m,owner}),'EX',900);
      return res.status(201).json({id,owner,chunkSize:CHUNK});
    }
    let id = b.id;
    if (b.action === 'open') {
      if (b.code !== undefined) {
        if (typeof b.code!=='string' || !/^\d{4}$/.test(b.code)) fail(400,'Enter the four-digit code.');
        await limit(req,'code',12,300);
        id = await redis('GET',prefix+'code:'+b.code);
      }
    }
    if (!validId(id)) gone();
    const key = prefix+id;
    if (b.action==='delete') {
      if (!validId(b.owner) || !(await redis('EVAL',revoke,1,key,b.owner,prefix+'code:',id))) gone();
      return res.status(200).json({deleted:true});
    }
    if (b.action==='extend') {
      if (!validId(b.owner)) gone();
      const minutes=lifetime(b.durationMinutes);
      const expires=await redis('EVAL',extend,1,key,b.owner,Date.now(),prefix+'code:',id,minutes);
      if (!expires) gone();
      return res.status(200).json({expires});
    }
    if (b.action==='finish') {
      if (!validId(b.owner)) gone();
      const seconds=lifetime(b.durationMinutes === undefined ? DEFAULT_MINUTES : b.durationMinutes)*60;
      for (let i=0;i<32;i++) {
        const code=String(randomInt(10000)).padStart(4,'0');
        const raw=await redis('EVAL',commit,2,key,prefix+'code:'+code,b.owner,id,code,seconds,Date.now(),MAX_WORDS);
        if (raw==='collision') continue;
        if (raw==='gone') gone();
        if (raw==='overlimit') fail(413,'Text can contain up to 1,000,000 words.');
        if (raw==='empty') fail(400,'Add a file or some text first.');
        if (raw==='incomplete') fail(409,'Upload incomplete. Retry the missing files.');
        const m=JSON.parse(raw);
        return res.status(200).json({code:m.code,id,expires:m.expires,createdAt:m.createdAt ?? m.expires-MAX_MINUTES*60000});
      }
      fail(503,'All available codes are busy. Try again shortly.');
    }
    const raw=await redis('GET',key);
    if (!raw) gone();
    const m=JSON.parse(raw);
    if (b.action==='expiry') {
      if (!m.code || Date.now()>=m.expires) gone();
      return res.status(200).json({expires:m.expires});
    }
    const textChunks=m.textChunks || 0;
    const fileChunks=m.chunks-textChunks;
    const isText=b.action==='uploadText' || b.action==='readText';
    if (isText || b.action==='upload' || b.action==='download') {
      const limit=isText ? textChunks : fileChunks;
      if (!Number.isInteger(b.index) || b.index<0 || b.index>=limit) fail(400,'Invalid chunk.');
      const index=isText ? fileChunks+b.index : b.index;
      const ck=key+':'+index;
      if (b.action==='upload' || b.action==='uploadText') {
        if (m.code || b.owner!==m.owner) gone();
        const extra=[];
        if (isText) {
          if (typeof b.data!=='string' || !b.data.length || b.data.length>TEXT_CHUNK) fail(400,'Invalid text chunk.');
          // Preserve exact UTF-16 strings, including unpaired surrogates, through Redis.
          let words=0;
          const runs=/\S+/g;
          while (runs.test(b.data)) words++;
          extra.push(index,4*words+2*Number(/^\S/.test(b.data))+Number(/\S/.test(b.data.at(-1))));
        } else {
          const expected=Math.min(CHUNK,m.size-b.index*CHUNK);
          if (typeof b.data!=='string' || b.data.length!==Math.ceil(expected/3)*4 || Buffer.from(b.data,'base64').toString('base64')!==b.data || Buffer.byteLength(b.data,'base64')!==expected) fail(400,'Invalid file data.');
        }
        const payload=isText ? JSON.stringify(b.data) : b.data;
        if (!(await redis('EVAL',put,2,key,ck,b.owner,payload,...extra))) gone();
        return res.status(200).json({received:true});
      }
      if (!m.code || Date.now()>=m.expires) gone();
      const data=await redis('GET',ck);
      if (data===null) gone();
      return res.status(200).json({data:isText ? JSON.parse(data) : data});
    }
    if (b.action==='open' && m.code && Date.now()<m.expires) {
      return res.status(200).json({id,code:m.code,expires:m.expires,text:m.text,textChunks,words:m.words,files:Array.isArray(m.files)?m.files:[],chunkSize:CHUNK});
    }
    gone();
  } catch (err) {
    const status=err.status || (err instanceof SyntaxError ? 400 : 503);
    res.status(status).json({error:err.status?err.message:status===400?'Invalid request.':'Storage is temporarily unavailable. Please try again.'});
  }
}
