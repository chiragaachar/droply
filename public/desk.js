'use strict';
const paths = {
  grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1.5 1-1.5 1.2-1.5 2.5m0 2.3v.2"/>',
  upload:'<path d="M12 15V3m-4 4 4-4 4 4M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  files:'<path d="M6 6V3h10l4 4v12h-3M3 8h9l4 4v9H3zM12 8v4h4"/>',
  text:'<path d="M3 5h18M3 10h12M3 15h18M3 20h10"/>',
  cloud:'<path d="M7 17H6a4.5 4.5 0 0 1-.7-9A7 7 0 0 1 18.7 8a4.5 4.5 0 0 1-.7 9h-1M12 21V11m-3 3 3-3 3 3"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  inbox:'<path d="m3 13 3-8h12l3 8v6H3zM3 13h5l2 3h4l2-3h5"/>',
  qr:'<path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM14 14h3v4h4v3h-6v-3m6-5v1"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  devices:'<rect x="2" y="4" width="14" height="12" rx="1.5"/><path d="M6 20h7m-4-4v4"/><rect x="15" y="10" width="7" height="11" rx="1.3"/>',
  user:'<circle cx="10" cy="7" r="3"/><path d="M3 20v-2a6 6 0 0 1 9-5m3 3 2 2 4-5"/>'
};
document.querySelectorAll('[data-icon]').forEach(el=>{el.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" class="ico">'+paths[el.dataset.icon]+'</svg>';});
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;if(cls)item.className=cls;return item;};
const button=(text,fn,cls='secondary')=>{const item=el('button',text,cls);item.type='button';item.addEventListener('click',fn);return item;};
const fmt=n=>n<1000?n+' B':n<1e6?(n/1000).toFixed(1)+' KB':(n/1e6).toFixed(1)+' MB';
function status(id,msg='',error=false){$(id).textContent=msg;$(id).classList.toggle('error',error);}
const WORD_LIMIT=1_000_000;
const TEXT_CHUNK=240_000;
let files=[],working=false;
const timers={};
let receiveSequence=0;
function countWords(value){
  const runs=/\S+/g;
  let count=0;
  while(runs.test(value))count++;
  return count;
}
async function api(body){
  let response;
  try{response=await fetch('/api/drop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(45000)});}
  catch{throw new Error('Connection interrupted. Check your connection and try again.');}
  const result=await response.json().catch(()=>({}));
  if(!response.ok){
    const error=new Error(result.error||'The transfer service is unavailable. Please try again.');
    error.status=response.status;
    throw error;
  }
  return result;
}
function refresh(){
  $('file-list').replaceChildren();
  files.forEach((f,i)=>{const li=el('li');const remove=button('×',()=>{files.splice(i,1);refresh();},'');remove.disabled=working;remove.setAttribute('aria-label','Remove '+f.name);li.append(el('span',f.name),el('small',fmt(f.size)),remove);$('file-list').append(li);});
  const words=countWords($('note').value);
  $('count').textContent=words.toLocaleString('en-US')+' / 1,000,000 words';
  $('count').classList.toggle('error',words>WORD_LIMIT);
  $('note').setAttribute('aria-invalid',String(words>WORD_LIMIT));
  const summary=[files.length?files.length+' file'+(files.length===1?'':'s')+' · '+fmt(files.reduce((n,f)=>n+f.size,0)):'',$('note').value.trim()?'Text included':''].filter(Boolean).join('  +  ');
  $('draft').textContent=summary;$('draft').hidden=!summary;
}
let countTimer;
$('note').oninput=()=>{clearTimeout(countTimer);countTimer=setTimeout(refresh,100);};
function addFiles(list){if(working)return;const all=[...files,...list];if(all.length>20||all.reduce((n,f)=>n+f.size,0)>50000000){status('send-status','Choose up to 20 files totalling 50 MB or less.',true);return;}files=all;status('send-status');refresh();}
$('dropzone').onclick=()=>$('picker').click();
$('picker').onchange=e=>{addFiles(e.target.files);e.target.value='';};
for(const name of ['dragenter','dragover','dragleave','drop'])$('dropzone').addEventListener(name,e=>{e.preventDefault();$('dropzone').classList.toggle('drag',name==='dragenter'||name==='dragover');if(name==='drop')addFiles(e.dataTransfer.files);});
function setWorking(value){working=value;for(const id of ['create','picker','dropzone','note','duration'])$(id).disabled=value;refresh();}
async function encode(blob){return new Promise((ok,fail)=>{const reader=new FileReader();reader.onerror=()=>fail(new Error('This file could not be read. Select it again.'));reader.onload=()=>ok(reader.result.split(',')[1]);reader.readAsDataURL(blob);});}
async function retry(fn){try{return await fn();}catch(err){if(!/interrupted|temporarily unavailable/i.test(err.message))throw err;return fn();}}
$('create').onclick=async()=>{
  if(working)return;
  if(!files.length&&!$('note').value.trim()){status('send-status','Choose a file or add text to create your drop.',true);return;}
  const note=$('note').value;
  if(countWords(note)>WORD_LIMIT){$('note').focus();refresh();status('send-status','Shorten your text to 1,000,000 words or fewer.',true);return;}
  setWorking(true);status('send-status','Preparing your drop…');
  let transfer,finished=false;
  try{
    const data=new Blob(files);
    const textChunks=note.length>TEXT_CHUNK ? Math.ceil(note.length/TEXT_CHUNK) : 0;
    transfer=await api({action:'start',text:textChunks?'':note,textChunks,files:files.map(f=>({name:f.name,size:f.size}))});
    for(let start=0;start<data.size;start+=transfer.chunkSize){
      const part=data.slice(start,start+transfer.chunkSize);const encoded=await encode(part);
      await retry(()=>api({action:'upload',...transfer,index:start/transfer.chunkSize,data:encoded}));
      status('send-status','Uploading · '+Math.round((start+part.size)/data.size*100)+'%');
    }
    for(let index=0;index<textChunks;index++){
      status('send-status','Sending text · '+(index+1)+' of '+textChunks);
      const part=note.slice(index*TEXT_CHUNK,(index+1)*TEXT_CHUNK);
      await retry(()=>api({action:'uploadText',...transfer,index,data:part}));
    }
    const share=await retry(()=>api({action:'finish',...transfer,durationMinutes:Number($('duration').value)}));finished=true;
    $('duration').value='5';
    files=[];$('note').value='';refresh();status('send-status','Drop created.');showShare({...share,owner:transfer.owner});
  }catch(err){status('send-status',err.message,true);}
  finally{if(transfer&&!finished)api({action:'delete',...transfer}).catch(()=>{});setWorking(false);}
};
function dialog(title){
  $('dialog-title').textContent=title;$('content').replaceChildren();status('dialog-status');
  if(!$('modal').open)$('modal').showModal();
  return $('content');
}
$('modal').setAttribute('aria-labelledby','dialog-title');$('dismiss').onclick=()=>$('modal').close();
$('modal').addEventListener('close',()=>{$('content').replaceChildren();});
$('modal').addEventListener('click',e=>{if(e.target===$('modal')){const r=$('modal').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)$('modal').close();}});
const formId=side=>side==='send'?'send-form':'receive';
function resetPanel(side,message=''){
  clearInterval(timers[side]);
  const result=$(side+'-result');
  result.hidden=true;
  result.replaceChildren();
  $(formId(side)).hidden=false;
  if(side==='receive'){
    receiveSequence++;
    $('open').disabled=false;
    $('code').value='';digits();
    if(location.hash.startsWith('#d='))history.replaceState(null,'',location.pathname+location.search);
  }
  status(side+'-status',message);
  $(side==='send'?'create':'code').focus({preventScroll:true});
}
function panel(side,title){
  clearInterval(timers[side]);
  const root=$(side+'-result');
  const heading=el('h3',title,'result-heading');
  heading.tabIndex=-1;
  root.replaceChildren(heading);
  root.hidden=false;
  $(formId(side)).hidden=true;
  heading.focus();
  return root;
}
function feedback(root){
  const line=el('p','','status');
  line.setAttribute('role','status');root.append(line);
  return (message,error=false)=>{line.textContent=message;line.classList.toggle('error',error);};
}
function countdown(side,drop,root){
  const label=el('p','','remaining');root.append(label);
  let checking=false, lastCheck=Date.now();
  async function tick(){
    const now=Date.now(), sec=Math.ceil((drop.expires-now)/1000);
    label.textContent=sec>0 ? 'Expires in '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0') : 'Checking expiry…';
    // An already-open receiver can learn about an extension without reopening the drop.
    if(checking || (sec>0 && (side==='send' || document.hidden || now-lastCheck<30000)))return;
    lastCheck=now;checking=true;
    try{
      const latest=await api({action:'expiry',id:drop.id});
      if(label.isConnected)drop.expires=Math.max(drop.expires,latest.expires);
    }catch(err){
      if(label.isConnected && (err.status===404 || Date.now()>=drop.expires)){
        resetPanel(side,err.status===404?'This drop has expired or was deleted.':'Could not check the expiry. Please reopen the drop.');
      }
    }finally{checking=false;}
  }
  timers[side]=setInterval(tick,1000);tick();
}
async function copy(value,what,root,notify){
  try{await navigator.clipboard.writeText(value);notify(what+' copied.');}
  catch{
    const field=el('textarea');field.value=value;field.readOnly=true;field.setAttribute('aria-label',what);
    root.querySelector('textarea')?.remove();root.append(field);field.focus();field.select();
    notify('Select and copy the highlighted '+what.toLowerCase()+'.');
  }
}
function qr(link){
  const matrix=new window.DropQR(-1,0);matrix.addData(link);matrix.make();
  const size=matrix.getModuleCount(), scale=5, c=el('canvas');c.width=c.height=(size+8)*scale;
  c.setAttribute('aria-label','Scan to open this drop');c.setAttribute('role','img');
  const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='#142e20';
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(matrix.isDark(y,x))ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
  return c;
}
function showShare(share){
  const root=panel('send','Your drop is ready');
  const link=location.origin+'/#d='+share.id;
  root.append(el('p','Enter this code on your other device, or scan the QR code.'));
  const box=el('div',undefined,'sharebox'),detail=el('div');
  detail.append(el('small','Drop code'),el('div',share.code,'sharecode'));
  box.append(qr(link),detail);root.append(box);
  const row=el('div',undefined,'row');root.append(row);
  const notify=feedback(root);
  row.append(button('Copy code',()=>copy(share.code,'Code',root,notify)),button('Copy link',()=>copy(link,'Link',root,notify)));
  countdown('send',share,root);
  const controls=el('div',undefined,'lifetime-control');
  const label=el('label','Extend total lifetime to');label.htmlFor='extend-duration';
  const choices=el('select');choices.id='extend-duration';
  const extendButton=button('Extend',async()=>{
    extendButton.disabled=choices.disabled=true;
    try{
      const result=await retry(()=>api({action:'extend',id:share.id,owner:share.owner,durationMinutes:Number(choices.value)}));
      share.expires=result.expires;
      updateChoices();
      notify('Drop lifetime extended to '+Math.round((share.expires-share.createdAt)/60000)+' minutes.');
    }catch(err){notify(err.message,true);}
    finally{extendButton.disabled=choices.disabled=false;}
  },'smallbutton');
  function updateChoices(){
    const longer=Array.from($('duration').options).filter(o=>share.createdAt+Number(o.value)*60000>share.expires);
    choices.replaceChildren(...longer.map(o=>new Option(o.text,o.value)));
    controls.hidden=!longer.length;
  }
  controls.append(label,choices,extendButton);root.append(controls);updateChoices();
  const actions=el('div',undefined,'result-actions');
  const next=button('Create another drop',()=>resetPanel('send'),'smallbutton');
  actions.append(next,button('Delete drop now',async e=>{
    const b=e.currentTarget;
    if(!b.dataset.confirm){b.dataset.confirm='yes';b.textContent='Confirm deletion';return;}
    next.disabled=b.disabled=true;
    try{await api({action:'delete',id:share.id,owner:share.owner});resetPanel('send','Drop deleted.');}
    catch(err){notify(err.message,true);next.disabled=b.disabled=false;}
  },'danger'));
  root.append(actions);
}
function digits(){const value=$('code').value.replace(/[^0-9]/g,'').slice(0,4);$('code').value=value;[...$('digits').children].forEach((b,i)=>{b.textContent=value[i]||'–';b.classList.toggle('filled',!!value[i]);});}
$('code').oninput=()=>{digits();status('receive-status');};
async function downloadFile(m,file,offset,btn,notify){
  btn.disabled=true;
  try{
    const pieces=[];const end=offset+file.size;
    for(let pos=offset;pos<end;){
      const index=Math.floor(pos/m.chunkSize),base=index*m.chunkSize;
      const result=await retry(()=>api({action:'download',id:m.id,index}));
      const binary=atob(result.data), bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
      const next=Math.min(base+bytes.length,end);
      if(next<=pos)throw new Error('Incomplete download. Please try again.');
      pieces.push(bytes.slice(pos-base,next-base));pos=next;btn.textContent=Math.round((pos-offset)/file.size*100)+'%';
    }
    const url=URL.createObjectURL(new Blob(pieces,{type:'application/octet-stream'}));
    const a=el('a');a.href=url;a.download=file.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    notify('Download started.');
  }catch(err){notify(err.message,true);}
  finally{btn.textContent='Download';btn.disabled=false;}
}
function showText(root,value,notify){
  const chunkSize=12000;
  const preview=el('pre','','receivedtext');
  const group=el('div',undefined,'text-tools');
  root.append(el('h4','Shared text'),preview,group);
  // Keep the visible document small enough to scroll smoothly on phones.
  const pages=[];
  for(let start=0;start<value.length;){
    let end=Math.min(start+chunkSize,value.length);
    if(end<value.length && /[\uD800-\uDBFF]/.test(value[end-1]))end--;
    pages.push([start,end]);start=end;
  }
  let page=0;
  const label=el('span','','meta');
  label.setAttribute('role','status');
  function render(){
    preview.textContent=value.slice(...pages[page]);preview.scrollTop=0;
    label.textContent='Page '+(page+1)+' of '+pages.length;
    prev.disabled=page===0;next.disabled=page===pages.length-1;
  }
  const prev=button('Previous',()=>{page--;render();},'smallbutton');
  const next=button('Next',()=>{page++;render();},'smallbutton');
  if(pages.length>1)group.append(prev,label,next);
  render();group.append(button('Copy all text',()=>copy(value,'Text',root,notify),'smallbutton'));
}
async function readNote(m,current){
  if(!m.textChunks)return m.text || '';
  const parts=[];
  for(let start=0;start<m.textChunks;start+=4){
    if(!current())return '';
    const batch=Array.from({length:Math.min(4,m.textChunks-start)},(_,i)=>
      retry(()=>api({action:'readText',id:m.id,index:start+i})).then(r=>r.data));
    parts.push(...await Promise.all(batch));
    if(current())status('receive-status','Loading text · '+Math.round(100*parts.length/m.textChunks)+'%');
  }
  return parts.join('');
}
async function openDrop(key){
  const sequence=++receiveSequence;
  const current=()=>sequence===receiveSequence;
  clearInterval(timers.receive);$('receive-result').hidden=true;$('receive-result').replaceChildren();$('receive').hidden=false;
  $('open').disabled=true;status('receive-status','Looking up your drop…');
  try{
    const m=await api({action:'open',...key});
    const value=await readNote(m,current);
    if(!current())return;
    if(Date.now()>=m.expires){
      m.expires=(await api({action:'expiry',id:m.id})).expires;
      if(!current())return;
    }
    const root=panel('receive','Drop '+m.code);
    const info=el('div');root.append(info);
    const notify=feedback(root);
    if(value)showText(info,value,notify);
    if(m.files.length){
      info.append(el('h4','Files'));let offset=0;
      for(const f of m.files){
        const start=offset;offset+=f.size;
        const row=el('div',undefined,'resultfile');
        row.append(el('span',f.name),el('small',fmt(f.size)),button('Download',e=>downloadFile(m,f,start,e.currentTarget,notify),'smallbutton'));
        info.append(row);
      }
    }
    countdown('receive',m,root);
    root.append(button('Open another drop',()=>resetPanel('receive'),'secondary'));
    status('receive-status');
  }catch(err){if(current()){status('receive-status',err.message,true);$('code').scrollIntoView({block:'nearest'});}}
  finally{if(current())$('open').disabled=false;}
}
$('receive').onsubmit=e=>{e.preventDefault();if(!$('open').disabled)openDrop({code:$('code').value});};
$('help').onclick=()=>{const root=dialog('How Droply works');for(const [title,body] of [['Create a drop','Add files, text, or both, then choose Create drop. Each drop holds up to 1,000,000 words and up to 20 files totalling 50 MB.'],['Open it on another device','Enter the four-digit code on Droply, scan the QR code with your camera, or open the shared link.'],['Save what you need','Copy the text or download individual files before the timer ends. Drops last 5 minutes by default. The sender can extend the total lifetime to 30 minutes.']])root.append(el('h3',title),el('p',body));};
$('privacy').onclick=()=>{const root=dialog('Privacy & expiry');root.append(el('p','Anyone with the four-digit code or shared link can open the drop. Codes have only 10,000 combinations. Keep sensitive material out of a drop.'),el('p','The timer starts when the upload finishes. The default is 5 minutes. The sender can extend it to a maximum of 30 minutes from that moment. You can delete the drop earlier from its sharing details. Copies already downloaded stay on the receiving device.'),el('p','Files and text are stored temporarily in Upstash Redis. Unfinished uploads expire after 15 minutes.'));};
function openLink(){const match=location.hash.match(/^#d=([a-f0-9]{48})$/);if(match)openDrop({id:match[1]});}
window.addEventListener('hashchange',openLink);openLink();
