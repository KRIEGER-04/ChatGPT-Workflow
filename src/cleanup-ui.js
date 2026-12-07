/* Local, on-demand bulk cleanup dialog. No requests until Scan is clicked. */
(function () {
  'use strict';
  const C=CGWCleanupCore;
  const PAGE=100;
  let active=null, cooldownUntil=0;
  const style=`
    :host { all:initial; color:CanvasText; color-scheme:light dark; font:13px/1.5 system-ui,sans-serif; }
    * { box-sizing:border-box; }
    dialog { position:fixed; inset:0; margin:auto; width:min(860px,calc(100vw - 24px)); max-width:calc(100vw - 24px); max-height:calc(100vh - 24px); padding:20px; background:Canvas; color:CanvasText; border:1px solid color-mix(in srgb,CanvasText 22%,transparent); border-radius:16px; box-shadow:0 12px 60px #0005; font:inherit; overflow:auto; }
    dialog::backdrop { background:rgba(0,0,0,.55); }
    h2 { font-size:20px; margin:0; } h3 { font-size:14px; margin:12px 0 4px; }
    p { margin:6px 0; } .muted { opacity:.75; font-size:12px; }
    .row { display:flex; align-items:center; flex-wrap:wrap; gap:8px; } .between { justify-content:space-between; }
    .section { border-top:1px solid color-mix(in srgb,CanvasText 14%,transparent); padding-top:12px; margin-top:12px; }
    label { display:inline-flex; align-items:center; gap:6px; }
    input,select,button { font:inherit; color:inherit; }
    input:not([type=checkbox]),select,button { background:Canvas; border:1px solid color-mix(in srgb,CanvasText 25%,transparent); border-radius:7px; padding:7px 10px; }
    button { cursor:pointer; } button:hover:not(:disabled) { background:color-mix(in srgb,CanvasText 7%,Canvas); } button:disabled { opacity:.45; cursor:default; }
    button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible { outline:2px solid #60a5fa; outline-offset:2px; }
    .primary { background:CanvasText; color:Canvas; font-weight:600; } .primary:hover:not(:disabled) { background:color-mix(in srgb,CanvasText 85%,Canvas); }
    .danger { border-color:#d04444; color:#c73939; font-weight:650; }
    @media (prefers-color-scheme:dark) { .danger { color:#ff9494; } }
    .search { flex:1; min-width:140px; }
    .list { border:1px solid color-mix(in srgb,CanvasText 16%,transparent); border-radius:9px; max-height:min(39vh,400px); overflow:auto; margin-top:8px; }
    .item { display:flex; align-items:flex-start; gap:9px; padding:8px 10px; border-bottom:1px solid color-mix(in srgb,CanvasText 10%,transparent); }
    .item:last-child { border-bottom:0; } .item input { margin-top:4px; flex:none; }
    .item-body { flex:1; min-width:0; overflow-wrap:anywhere; } .item a { color:inherit; text-decoration:underline; text-underline-offset:2px; }
    .date { flex:none; font-size:12px; opacity:.72; } .status { min-height:20px; overflow-wrap:anywhere; }
    .progress { width:100%; height:9px; } [hidden] { display:none!important; }
    .warning { border-left:3px solid #c58b30; padding-left:10px; }
    @media(max-width:500px) { dialog { padding:12px; } .date { display:none; } }
  `;
  const node=(tag,attrs={},text)=>{const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(text!=null)n.textContent=text;return n;};
  const button=(text,fn,cls)=>{const n=node('button',{type:'button'},text);if(cls)n.className=cls;n.addEventListener('click',e=>{e.stopPropagation();fn(e);});return n;};
  const label=(text,control)=>{const l=node('label');l.append(node('span',{},text),control);return l;};
  const check=(text,checked=false)=>{const n=node('input',{type:'checkbox'});n.checked=checked;const l=node('label');l.append(n,node('span',{},text));return {n,l};};
  const select=(choices)=>{const n=node('select');for(const [value,text] of choices)n.append(node('option',{value},text));return n;};
  const text=(n,s)=>{n.textContent=s;};
  const fmt=t=>Number.isFinite(t)?new Date(t).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'Unknown date';
  function open() {
    if(active?.host?.isConnected){active.dialog.focus();return;}
    if(location.origin!=='https://chatgpt.com')return;
    const host=node('div',{'data-cgw-ui':'',id:'cgw-cleanup'});
    const shadow=host.attachShadow({mode:'closed'}), dialog=node('dialog',{'aria-label':'Bulk cleanup'});
    shadow.append(node('style',{},style),dialog);document.body.append(host);
    active={host,dialog};
    const api=C.client();
    const initialChat=CGW.chat(location.href)?.id||null;
    // States: empty -> scan -> preview -> review -> running -> finished.
    let projectSummary='', phase='empty', data=[], selected=new Set(), scanSession=null, scanMode='', scanArchived=false, scanWarnings=[], page=0, reviewed=[], reviewOpts=null, results=[], stop=false, notice='', outcome='';
    let workEpoch=0;
    const head=node('div',{class:'row between'}), close=button('Close',()=>{if(!busy())dismiss();});head.append(node('h2',{},'Bulk cleanup'),close);
    const intro=node('p',{class:'muted'},'Permanently delete entire conversations, or separately move saved files to Trash. Nothing is deleted by a scan.');
    const controls=node('div',{class:'section'}), controlRow=node('div',{class:'row'});
    const mode=select([['chat','Conversations'],['file','Saved files (Library / Space)']]);mode.setAttribute('aria-label','Cleanup type');
    const cutoff=node('input',{type:'date','aria-label':'Before date'});
    const basis=select([['updated','Last activity'],['created','Created']]);basis.setAttribute('aria-label','Date basis');
    const basisLabel=label('Date basis',basis);
    const archive=check('Include archived chats',true);
    const scan=button('Scan',()=>doScan(),'primary');
    controlRow.append(label('Clean up',mode),label('Before',cutoff),basisLabel,scan);
    const flags=node('div',{class:'row'});flags.append(archive.l,node('span',{class:'muted'},'Projects always excluded'));
    const scope=node('p',{class:'muted'});controls.append(controlRow,flags,scope);
    const status=node('p',{class:'status',role:'status','aria-live':'polite'});
    const summary=node('p',{class:'muted'});
    const warnings=node('p',{class:'muted warning',hidden:''});
    const preview=node('section',{class:'section',hidden:''});
    const filterbar=node('div',{class:'row'}), search=node('input',{type:'search',class:'search',placeholder:'Filter by title or filename','aria-label':'Filter results'});
    const onlySelected=check('Selected only');
    const all=button('Select all matches',()=>{for(const r of matches(false))selected.add(r.id);page=0;paint();});
    const clear=button('Deselect all',()=>{selected.clear();page=0;paint();});
    filterbar.append(search,all,clear,onlySelected.l);
    const list=node('div',{class:'list',role:'group','aria-label':'Cleanup candidates'});
    const pager=node('div',{class:'row between'}), prev=button('Previous',()=>{page--;paintList();}), next=button('Next',()=>{page++;paintList();}), pageText=node('span',{class:'muted'});
    pager.append(prev,pageText,next);
    const foot=node('div',{class:'row between'}), count=node('strong'), review=button('Review deletion',()=>{
      const opts=options();reviewed=data.filter(r=>selected.has(r.id)&&C.eligible(r,opts));
      if(!reviewed.length)return;
      reviewOpts=opts;phase='review';page=0;typed.value='';notice='';paint();typed.focus();
    },'danger');foot.append(count,review);
    preview.append(filterbar,list,pager,foot);
    const confirmArea=node('section',{class:'section',hidden:''}), confirmTitle=node('h3'), confirmText=node('p',{class:'warning'});
    const typed=node('input',{type:'text',autocomplete:'off',spellcheck:'false','aria-label':'Type confirmation'});
    const confirmRow=node('div',{class:'row'}), back=button('Back to selection',()=>{phase='preview';typed.value='';notice='';page=0;paint();}), go=button('Delete selected',e=>{if(e.isTrusted)void execute();},'danger');
    confirmRow.append(typed,go,back);confirmArea.append(confirmTitle,confirmText,confirmRow);
    const job=node('section',{class:'section',hidden:''}), progress=node('progress',{class:'progress',value:'0',max:'1'}), jobText=node('p',{class:'muted'}), jobActions=node('div',{class:'row'});
    const halt=button('Stop after current request',()=>{stop=true;notice='Stopping after the in-flight request…';paintStatus();});
    const rescan=button('Start a fresh scan',()=>{if(!busy())void doScan();});
    const download=button('Download result report',()=>{
      const contents=JSON.stringify({mode:scanMode,cutoff:cutoff.value,dateBasis:basis.value,results,remaining:reviewed.filter(r=>!results.some(x=>x.id===r.id)).map(r=>({id:r.id,name:r.name})),note:outcome},null,2);
      const url=URL.createObjectURL(new Blob([contents],{type:'application/json'})),a=node('a',{href:url,download:'chatgpt-cleanup-report.json'});a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
    });
    jobActions.append(halt,rescan,download);job.append(progress,jobText,jobActions);
    const fileHelp=node('p',{class:'muted warning',hidden:''});
    const space=node('a',{href:'https://chatgpt.com/space/files',target:'_blank',rel:'noopener noreferrer'},'Open Space / Library');
    fileHelp.append('Saved files are separate from conversations and may be reused. This tool moves selected files to Trash; use ',space,' → Settings → Trash → Delete forever for the selected files. Empty Trash only if every item there should be permanently deleted.');
    dialog.append(head,intro,controls,status,summary,warnings,preview,confirmArea,job,fileHelp);
    function busy(){return phase==='scanning'||phase==='running';}
    function current(){return CGW.chat(location.href)?.id||initialChat;}
    function options(){return {cutoff:C.cutoffDate(cutoff.value),basis:basis.value,current:initialChat||current(),archived:archive.n.checked};}
    function matches(respectSelected=true){const o=options(),q=search.value.trim().toLocaleLowerCase();return data.filter(r=>C.eligible(r,o)&&(!q||r.name.toLocaleLowerCase().includes(q))&&(!respectSelected||!onlySelected.n.checked||selected.has(r.id))).sort((a,b)=>C.dateOf(a,o.basis)-C.dateOf(b,o.basis)||a.id.localeCompare(b.id));}
    function dismiss(){workEpoch++;scanSession=null;data=[];reviewed=[];selected.clear();dialog.close();host.remove();if(active?.host===host)active=null;}
    function reset(){workEpoch++;projectSummary='';phase='empty';data=[];selected.clear();scanSession=null;scanWarnings=[];reviewed=[];results=[];notice='';outcome='';page=0;search.value='';onlySelected.n.checked=false;paint();}
    function paintStatus(){text(status,notice);}
    function paintList(){
      let rows=phase==='review'?reviewed:matches();
      const pages=Math.max(1,Math.ceil(rows.length/PAGE));page=Math.min(pages-1,Math.max(0,page));
      list.replaceChildren();
      for(const r of rows.slice(page*PAGE,(page+1)*PAGE)){
        const row=node('div',{class:'item'}), b=node('div',{class:'item-body'});
        const cb=node('input',{type:'checkbox','aria-label':`Select ${r.name}`});cb.checked=selected.has(r.id);cb.disabled=phase==='review';
        cb.addEventListener('change',()=>{if(cb.checked)selected.add(r.id);else selected.delete(r.id);if(onlySelected.n.checked)paintList();paintCount();});
        const title=r.kind==='chat'?node('a',{href:`https://chatgpt.com/c/${r.id}`,target:'_blank',rel:'noopener noreferrer'},r.name):node('span',{},r.name);
        b.append(title);
        const desc=r.kind==='chat'?[r.archived?'Archived':'History',r.protected?'Known protected chat':null,`Created ${fmt(r.created)} · Activity ${fmt(r.updated)}`].filter(Boolean).join(' · '):`Saved/uploaded ${fmt(r.created)}`;
        b.append(node('div',{class:'muted'},desc));row.append(cb,b);list.append(row);
      }
      if(!rows.length)list.append(node('p',{class:'muted',style:'padding:10px'},'No matching records.'));
      prev.disabled=page===0;next.disabled=page===pages-1;text(pageText,`${rows.length.toLocaleString()} records · Page ${page+1} of ${pages}`);
    }
    function paintCount(){const n=selected.size;text(count,`${n.toLocaleString()} selected`);review.disabled=phase!=='preview'||n===0;all.hidden=mode.value==='file';all.disabled=phase!=='preview'||mode.value==='file'||!matches(false).length;clear.disabled=phase!=='preview'||!n;}
    function paint(){
      const f=mode.value==='file', locked=busy()||phase==='review';
      for(const x of [mode,cutoff,basis,archive.n,scan])x.disabled=locked;
      if(phase==='finished'){mode.disabled=false;cutoff.disabled=false;basis.disabled=false;archive.n.disabled=false;}
      basisLabel.hidden=flags.hidden=f;
      scan.disabled=locked||C.cutoffDate(cutoff.value)===null;
      close.disabled=busy();
      text(scope,`${cutoff.value?`Before ${cutoff.value}, 00:00 local time (exclusive). `:'Choose a cutoff date. '}${f?'File age uses the later known upload/save date. Known project files, folders and shared items are skipped. Select files individually; reuse in retained chats cannot be verified.':'Always excluded: project/GPT chats, unknown membership, pinned/locked chats and this conversation. Other open tabs are not protected.'}`);
      const canPreview=phase==='preview'||phase==='review';preview.hidden=!canPreview;
      filterbar.hidden=phase==='review';foot.hidden=phase==='review';confirmArea.hidden=phase!=='review';job.hidden=!(busy()||phase==='finished');fileHelp.hidden=!f;
      warnings.hidden=!scanWarnings.length;text(warnings,scanWarnings.join(' '));
      const n=data.length, eligible=data.filter(r=>C.eligible(r,options())).length;
      text(summary,scanSession?`${scanSession.label} · ${projectSummary}${n.toLocaleString()} returned · ${eligible.toLocaleString()} eligible before cutoff · ${data.filter(r=>!Number.isFinite(C.dateOf(r,basis.value))).length} missing usable dates.`:'');
      if(canPreview){paintList();paintCount();}
      if(phase==='review'){
        const n=reviewed.length,verb=f?'Move to Trash':'Permanently delete';text(confirmTitle,`${verb}: ${n.toLocaleString()} ${f?'files':'conversations'}`);
        text(confirmText,f?'Only select files you know are no longer needed. Known project files are excluded, but indirect references in retained chats and projects cannot be verified. This is independent of chat deletion.':'Review the complete selection above. Deleted conversations cannot be restored. Project membership and changes are checked again before deletion. Unknown membership is skipped.');
        typed.placeholder=`Type DELETE ${n}`;go.disabled=typed.value!==`DELETE ${n}`;text(go,f?'Move to Trash':'Delete permanently');
      }
      halt.hidden=!busy();rescan.hidden=phase!=='finished';download.hidden=phase!=='finished'||!reviewed.length;
      progress.max=Math.max(1,reviewed.length);progress.value=results.length;
      const success=results.filter(x=>x.status==='confirmed').length,skipped=results.filter(x=>x.status.startsWith('skipped')).length,failed=results.filter(x=>x.status==='not confirmed').length;
      text(jobText,phase==='scanning'?'Scanning server listings…':`${success} confirmed · ${skipped} skipped · ${failed} unconfirmed · ${Math.max(0,reviewed.length-results.length)} not attempted`);
      paintStatus();
    }
    async function doScan(){
      if(busy()||C.cutoffDate(cutoff.value)===null)return;
      if(Date.now()<cooldownUntil){notice=`Rate limit cooldown until ${fmt(cooldownUntil)}. No request sent.`;paintStatus();return;}
      const epoch=++workEpoch;stop=false;phase='scanning';data=[];selected.clear();reviewed=[];results=[];scanSession=null;scanWarnings=[];search.value='';onlySelected.n.checked=false;page=0;outcome='';
      scanMode=mode.value;scanArchived=archive.n.checked;projectSummary='';notice='Checking the signed-in account…';paint();
      try{
        const s=await api.session();
        const callbacks={archived:scanArchived,projectProgress:(n,m)=>{notice=`Checking project exclusions: ${n} projects · ${m} chats…`;paintStatus();},stop:()=>stop||epoch!==workEpoch,progress:n=>{notice=`Scanning ${scanMode==='chat'?'conversations':'saved files'}: ${n.toLocaleString()} records returned…`;paintStatus();}};
        const result=await (scanMode==='chat'?C.scanChats(api,s,callbacks):C.scanFiles(api,s,callbacks));
        if(stop||epoch!==workEpoch)throw new Error('Scan stopped. No partial results enabled.');
        const after=await api.session();C.ensureAccount(s,after);scanSession={key:s.key,label:s.label};data=result.rows;projectSummary=`${result.projectCount} projects checked · ${scanMode==='chat'?`${result.projectChats} project chats indexed · ${data.filter(r=>r.association==='project').length} project and ${data.filter(r=>r.association==='unknown').length} unknown-membership history rows excluded · `:''}`;scanWarnings=[...result.warnings,scanMode==='chat'?'History listings may omit older, starred or locked chats. Project checks use returned metadata; this is not an account-wide completeness guarantee.':'This listing may omit nested folders and files not saved to Library/Space. It cannot prove which chats still use a file.'];
        phase='preview';notice='Scan complete. Review candidates and select only records to remove.';
      }catch(e){phase='empty';data=[];scanSession=null;notice=e.message||'Scan failed.';if(e.wait)cooldownUntil=Date.now()+e.wait;}
      paint();
    }
    async function execute(){
      if(phase!=='review'||!scanSession||mode.value!==scanMode||typed.value!==`DELETE ${reviewed.length}`||!reviewed.length)return;
      if(Date.now()<cooldownUntil){notice=`Rate limit cooldown until ${fmt(cooldownUntil)}. No request sent.`;paintStatus();return;}
      if(archive.n.checked!==scanArchived&&scanMode==='chat'){notice='Scope changed. Rescan.';paintStatus();return;}
      const snapshot=reviewed.slice(),opts={...reviewOpts},expected={key:scanSession.key};
      phase='running';stop=false;results=[];notice='Rechecking the reviewed selection…';paint();
      async function work(){return C.run(api,expected,snapshot,opts,{stop:()=>stop||!host.isConnected,current,progress:p=>{results=p.results.slice();notice=p.phase==='recheck-projects'?`Rechecking projects: ${p.n} projects · ${p.m} chats…`:p.phase==='recheck-files'?`Rechecking saved files: ${p.n.toLocaleString()} returned…`:'Processing reviewed selection…';paint();}});}
      try{
        // Web Locks are available in recent Firefox; a second cleanup cannot
        // start while the first holds the account-scoped lock, where supported.
        let result;
        if(navigator.locks?.request){result=await navigator.locks.request('cgw-bulk-cleanup',{ifAvailable:true},lock=>{if(!lock)throw new Error('Another cleanup is running in this browser.');return work();});}else result=await work();
        results=result.results;
        if(result.error){if(result.error.wait)cooldownUntil=Date.now()+result.error.wait;outcome=result.error.message;}
        else outcome=result.stopped?'Stopped by user.':'Reviewed batch finished.';
      }catch(e){outcome=e.message||'Cleanup stopped.';if(e.wait)cooldownUntil=Date.now()+e.wait;}
      phase='finished';scanSession=null;selected.clear();typed.value='';notice=`${outcome} ${scanMode==='chat'?'Refresh ChatGPT to update its history.':'Use the native Trash controls for permanent file removal.'} Scan again before any further deletion.`;paint();
    }
    mode.addEventListener('change',reset);archive.n.addEventListener('change',reset);
    for(const x of [cutoff,basis])x.addEventListener('change',()=>{if(phase==='finished'){reset();return;}selected.clear();onlySelected.n.checked=false;page=0;paint();});
    search.addEventListener('input',()=>{selected.clear();onlySelected.n.checked=false;page=0;paint();});
    onlySelected.n.addEventListener('change',()=>{page=0;paintList();});
    typed.addEventListener('input',()=>{go.disabled=typed.value!==`DELETE ${reviewed.length}`;});
    dialog.addEventListener('cancel',e=>{e.preventDefault();if(!busy())dismiss();});
    dialog.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();}});
    paint();dialog.showModal();cutoff.focus();
  }
  globalThis.CGWCleanup={open};
})();
