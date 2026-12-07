/* Bulk cleanup: independent, explicit user action. All HTTP is same-origin.
 * Internal ChatGPT web endpoints are not a public API. Fail closed on drift. */
(function (root) {
  'use strict';
  const ORIGIN = 'https://chatgpt.com';
  const LIMIT = 50, MAX_PAGES = 2000;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  // Conversation IDs are UUIDs. File IDs are opaque URL-safe identifiers.
  const uuid = x => typeof x === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(x);
  const fileId = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(x);
  function timestamp(x) {
    if (typeof x === 'number' && Number.isFinite(x) && x > 0) {
      const t = x < 1e12 ? x * 1000 : x;
      return t >= Date.UTC(2022, 0, 1) && t < Date.UTC(2100, 0, 1) ? Math.round(t) : null;
    }
    if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(x)) return null;
    const t = Date.parse(x);
    return Number.isFinite(t) && t >= Date.UTC(2022,0,1) && t < Date.UTC(2100,0,1) ? t : null;
  }
  function cutoffDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [y,m,d] = s.split('-').map(Number);
    const a = new Date(y,m-1,d);
    return a.getFullYear() === y && a.getMonth() === m-1 && a.getDate() === d ? +a : null;
  }
  // Missing metadata is NOT evidence that a chat is outside projects.
  // Keep all gizmo-associated chats, even custom GPTs, in this first release.
  function association(x) {
    if (!obj(x)) return 'unknown';
    const refs = [x.project_id, x.project, x.project_ids, x.parent_project_id, x.gizmo_id, x.conversation_template_id];
    if (refs.some(v => typeof v === 'string' && /^g-p-/i.test(v)) ||
        [x.project_id,x.project,x.parent_project_id].some(v => v != null) ||
        (x.project_ids != null && (!Array.isArray(x.project_ids) || x.project_ids.length)) ||
        x.is_project === true || ['project','snorlax'].includes(String(x.gizmo_type).toLowerCase())) return 'project';
    if (x.gizmo_id != null || x.conversation_template_id != null || x.gizmo_type != null) return 'associated';
    return own(x,'gizmo_id') && x.gizmo_id === null &&
      (!own(x,'is_project') || x.is_project === false || x.is_project === null) ? 'ordinary' : 'unknown';
  }
  function protectedChat(x) {
    return !!(x.is_starred || x.is_pinned || x.pinned_time || x.is_favorite || x.is_locked || x.is_read_only || association(x) !== 'ordinary');
  }
  function chatRecord(x, archived) {
    if (!obj(x) || !uuid(x.id)) throw new Error('History listing returned an invalid conversation identifier. No deletion enabled.');
    return { id: x.id, name: typeof x.title === 'string' ? x.title : '(Untitled)', created: timestamp(x.create_time), updated: timestamp(x.update_time), archived: typeof x.is_archived === 'boolean' ? x.is_archived : archived, association: association(x), protected: protectedChat(x), kind: 'chat' };
  }
  function fileRecord(x) {
    if (!obj(x)) throw new Error('Unexpected file record.');
    if (x.kind === 'directory') return null;
    if (x.kind !== 'file' || !fileId(x.id) || !fileId(x.file_id) || typeof x.name !== 'string' || !x.name || x.name.length > 1024 || (x.parent_directory_id != null && !fileId(x.parent_directory_id))) throw new Error('Unrecognized Library file metadata. No deletion enabled.');
    if (x.trashed_at != null || (x.access_kind != null && x.access_kind !== 'owned') || x.project_id != null || x.gizmo_id != null || x.is_project === true) return null;
    const dates = [timestamp(x.record_creation_time), timestamp(x.file_upload_time)].filter(t => t !== null);
    return { id:x.id, file:x.file_id, name:x.name, parent:x.parent_directory_id || null, created:dates.length ? Math.max(...dates) : null, kind:'file' };
  }
  function dateOf(r, basis) { return r.kind === 'file' || basis === 'created' ? r.created : r.updated; }
  function eligible(r, opts) {
    const t = dateOf(r, opts.basis);
    return Number.isFinite(opts.cutoff) && Number.isFinite(t) && t < opts.cutoff &&
      (r.kind === 'file' ? !r.protected : (r.kind === 'chat' && r.association === 'ordinary' && Number.isFinite(r.updated) && r.id !== opts.current && !r.protected && (opts.archived || !r.archived)));
  }
  function sameFile(a,b) { return !!b && a.id === b.id && a.file === b.file && a.name === b.name && a.parent === b.parent && a.created === b.created; }
  function freshChat(r, d, opts) {
    if (!obj(d) || (d.conversation_id ?? d.id) !== r.id) throw new Error('Conversation detail did not identify the requested chat. Stop and rescan.');
    if (typeof d.title !== 'string' || timestamp(d.update_time) === null) return false;
    const updated = timestamp(d.update_time), created = timestamp(d.create_time);
    // Never delete a chat updated or renamed since the preview. A small
    // tolerance is for numeric-second vs millisecond representation only.
    if (updated !== r.updated || d.title !== r.name) return false;
    if (opts.basis === 'created' && created !== r.created) return false;
    return eligible({ ...r, updated, created: created ?? r.created, association: association(d), protected: r.protected || protectedChat(d), archived: typeof d.is_archived === 'boolean' ? d.is_archived : r.archived }, opts);
  }
  function retryAfter(response) {
    const raw = response.headers?.get?.('retry-after');
    if (!raw) return 60000;
    const n = Number(raw), t = Number.isFinite(n) && n >= 0 ? n * 1000 : Date.parse(raw) - Date.now();
    return Number.isFinite(t) ? Math.max(1000, t) : 60000;
  }
  class RequestError extends Error {
    constructor(msg, status, wait = 0) { super(msg); this.status = status; this.wait = wait; }
  }
  function client(fetcher = (...args) => fetch(...args)) {
    async function json(path, { session, method = 'GET', body, allowEmpty = false } = {}) {
      if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new Error('Request outside cleanup allowlist.');
      const u = new URL(path, ORIGIN);
      const p = u.pathname;
      const detail = /^\/backend-api\/conversations?\/[a-f0-9-]+$/i.test(p);
      const read = p === '/api/auth/session' || p === '/backend-api/conversations' || detail || p === '/backend-api/files/library/nodes' || p === '/backend-api/gizmos/snorlax/sidebar' || /^\/backend-api\/gizmos\/g-p-[a-f0-9]{32}\/conversations$/i.test(p);
      const mutation = (method === 'PATCH' && /^\/backend-api\/conversation\/[a-f0-9-]+$/i.test(p)) || (method === 'DELETE' && /^\/backend-api\/files\/library\/files\/[A-Za-z0-9_-]+$/.test(p));
      if (u.origin !== ORIGIN || !(method === 'GET' && read || mutation)) throw new Error('Request outside cleanup allowlist.');
      const headers = { Accept:'application/json' };
      if (session) { headers.Authorization = `Bearer ${session.token}`; if (session.account) headers['ChatGPT-Account-Id'] = session.account; }
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45000);
      try {
        let res;
        try { res = await fetcher(u.href, { method, credentials:'include', cache:'no-store', redirect:'error', headers, signal:controller.signal, ...(body === undefined ? {} : { body:JSON.stringify(body) }) }); }
        catch (_) { throw new RequestError('Network error or timeout. A deletion may have reached ChatGPT; rescan before retrying.', 0); }
        if (!res.ok) throw new RequestError(res.status === 429 ? 'ChatGPT rate-limited the request. Stop and rescan after the cooldown.' : `ChatGPT returned HTTP ${res.status}. Stop and rescan.`, res.status, res.status === 429 ? retryAfter(res) : 0);
        if (allowEmpty && res.status === 204) return { success:true };
        try { return await res.json(); }
        catch (_) { throw new Error('ChatGPT did not return valid JSON. Stop and rescan.'); }
      } finally { clearTimeout(timer); }
    }
    async function session() {
      const d = await json('/api/auth/session');
      const user = d?.user?.id, account = d?.account?.id;
      if (typeof d?.accessToken !== 'string' || !d.accessToken || !(typeof user === 'string' && user || typeof account === 'string' && account)) throw new Error('Sign in to ChatGPT first. Unable to identify the current account.');
      // The token never leaves this function's caller except in ChatGPT request headers.
      return { token:d.accessToken, account:typeof account === 'string' ? account : '', key:JSON.stringify([user || '', account || '']), label:[d.user?.email || 'Signed-in account', d.account?.name || d.account?.planType || ''].filter(Boolean).join(' · ') };
    }
    return { json, session };
  }
  function ensureAccount(a,b) { if (a.key !== b.key) throw new Error('Account/workspace changed. Start a new scan.'); }
  // Independently index visible owned AND shared projects. Missing, malformed
  // or incomplete project pages block cleanup rather than weakening protection.
  async function scanProjects(api,s,{stop=()=>false,progress=()=>{},delay=sleep,files=false}={}) {
    const projects=new Set(), chats=new Set(), projectFiles=new Set();
    async function pages(path, params, consume) {
      let cursor=params.cursor??null;
      const seen=new Set();
      for(let i=0;i<MAX_PAGES;i++){
        if(stop()) throw new Error('Scan stopped. No partial results enabled.');
        const q=new URLSearchParams(params); if(cursor!==null)q.set('cursor',cursor);
        const d=await api.json(path+'?'+q,{session:s});
        if(!obj(d)||!Array.isArray(d.items)||!own(d,'cursor')||d.has_missing_conversations===true)throw new Error('Project inventory could not be verified. Cleanup blocked.');
        for(const x of d.items)consume(x);
        progress(projects.size,chats.size);
        if(d.cursor===null){if(d.has_more===true)throw new Error('Incomplete project inventory. Cleanup blocked.');return;}
        if(typeof d.cursor!=='string'||!d.cursor||d.cursor.length>16384||seen.has(d.cursor)||d.cursor===cursor||!d.items.length)throw new Error('Project pagination stalled. Cleanup blocked.');
        seen.add(d.cursor);cursor=d.cursor;await delay(150);
      }
      throw new Error('Project pagination limit reached. Cleanup blocked.');
    }
    await pages('/backend-api/gizmos/snorlax/sidebar',{owned_only:'false',conversations_per_gizmo:'0',limit:'20'},x=>{
      const id=x?.gizmo?.gizmo?.id;
      if(typeof id!=='string'||!/^g-p-[a-f0-9]{32}$/i.test(id))throw new Error('Unrecognized project metadata. Cleanup blocked.');
      projects.add(id);
      if(files){
        if(!Array.isArray(x.gizmo.files))throw new Error('Project file inventory unavailable. File cleanup blocked.');
        for(const f of x.gizmo.files){
          const ids=[f?.file_id,f?.id].filter(fileId);
          if(!ids.length)throw new Error('Unrecognized project file metadata. File cleanup blocked.');
          ids.forEach(id=>projectFiles.add(id));
        }
      }
    });
    if(!files)for(const id of projects)await pages('/backend-api/gizmos/'+id+'/conversations',{cursor:'0',owned_only:'false',limit:'50'},x=>{
      if(!uuid(x?.id))throw new Error('Unrecognized project conversation. Cleanup blocked.');
      chats.add(x.id);
    });
    return {projects,chats,projectFiles};
  }
  async function chatDetail(api,s,id){
    // Recent UI uses plural detail route; older builds used singular.
    // A fallback is read-only, never retry a mutation on a different route.
    try{return await api.json('/backend-api/conversations/'+id,{session:s});}
    catch(e){if(e.status!==404&&e.status!==405)throw e;return api.json('/backend-api/conversation/'+id,{session:s});}
  }
  async function scanChats(api, s, { archived = true, stop = () => false, progress = () => {}, delay = sleep, projectProgress = () => {} } = {}) {
    const index = await scanProjects(api,s,{stop,progress:projectProgress,delay});
    const map = new Map(), warnings = [];
    // Standard history and archived history are distinct. Never issue an
    // account-wide deletion; only IDs from a completed, reviewed scan.
    for (const archive of archived ? [false,true] : [false]) {
      let offset = 0, pages = 0, total = null;
      const seen = new Set();
      while (true) {
        if (stop()) throw new Error('Scan stopped. No partial results enabled.');
        if (++pages > MAX_PAGES) throw new Error('History pagination limit reached. No partial results enabled.');
        const q = new URLSearchParams({offset:String(offset),limit:String(LIMIT),order:'updated',is_archived:String(archive)});
        const d = await api.json('/backend-api/conversations?' + q, {session:s});
        if (!obj(d) || !Array.isArray(d.items)) throw new Error('Unrecognized history listing. No partial results enabled.');
        if (d.has_missing_conversations === true) warnings.push('ChatGPT reports missing conversations.');
        if (Number.isSafeInteger(d.total) && d.total >= 0) total = d.total;
        if (!d.items.length) { if (d.has_more === true) throw new Error('History pagination stalled. No partial results enabled.'); break; }
        let added = 0;
        for (const x of d.items) {
          const r = chatRecord(x, archive);
          if(index.chats.has(r.id)){r.association='project';r.protected=true;}
          if (seen.has(r.id)) continue;
          seen.add(r.id); added++;
          // A conversation appearing in both passes may have moved; exclude
          // contradictory records rather than presenting a stale candidate.
          if (map.has(r.id)) {
            const old = map.get(r.id);
            if (!old || old.archived !== r.archived || old.updated !== r.updated || old.association !== r.association || old.protected !== r.protected) map.set(r.id,null);
          } else map.set(r.id,r);
        }
        if (!added) throw new Error('History pagination repeated a page. No partial results enabled.');
        offset += d.items.length;
        progress(map.size);
        // Do not trust a short page as evidence of end when a server caps limit.
        if (d.has_more === false || (total !== null && offset >= total && d.has_more !== true)) break;
        await delay(150);
      }
      if (total !== null && seen.size < total) warnings.push(`${archive ? 'Archived' : 'Active'} listing returned ${seen.size} of ${total} reported chats.`);
    }
    const rows = [...map.values()].filter(Boolean);
    if (rows.length !== map.size) warnings.push('Chats that changed during the scan were excluded.');
    return { rows, warnings:[...new Set(warnings)], projectCount:index.projects.size, projectChats:index.chats.size };
  }
  async function scanFiles(api,s,{stop=()=>false,progress=()=>{},delay=sleep,projectProgress=()=>{}}={}) {
    const index=await scanProjects(api,s,{stop,progress:projectProgress,delay,files:true});
    const map = new Map(), cursors = new Set();
    let cursor = null, folders = 0, skipped = 0, projectSkipped=0;
    for (let i=0;i<MAX_PAGES;i++) {
      if (stop()) throw new Error('Scan stopped. No partial results enabled.');
      const d = await api.json('/backend-api/files/library/nodes'+(cursor ? '?'+new URLSearchParams({cursor}) : ''), {session:s});
      if (!obj(d) || !Array.isArray(d.items) || !own(d,'cursor')) throw new Error('Unrecognized Library listing. No partial results enabled.');
      for (const x of d.items) {
        const r = fileRecord(x);
        if (r) {
          if(index.projectFiles.has(r.id)||index.projectFiles.has(r.file)){projectSkipped++;continue;}
          if (map.has(r.id) && !sameFile(r,map.get(r.id))) throw new Error('Library metadata changed during scan. Rescan.');
          map.set(r.id,r);
        } else if (x.kind === 'directory') folders++; else skipped++;
      }
      progress(map.size);
      if (d.cursor === null) return { rows:[...map.values()],warnings:[...(folders ? [`${folders} folders skipped; nested files may not be included.`]:[]),...(skipped ? [`${skipped} trashed/shared/protected records skipped.`]:[]),...(projectSkipped?[`${projectSkipped} known project files excluded.`]:[])],projectCount:index.projects.size };
      if (typeof d.cursor !== 'string' || !d.cursor || d.cursor.length > 16384 || cursors.has(d.cursor)) throw new Error('Invalid or repeated Library cursor. No partial results enabled.');
      cursors.add(d.cursor); cursor=d.cursor; await delay(150);
    }
    throw new Error('Library pagination limit reached. No partial results enabled.');
  }
  async function remove(api,s,r) {
    let result;
    if (r.kind === 'chat' && uuid(r.id) && r.association === 'ordinary' && !r.protected) result = await api.json('/backend-api/conversation/'+r.id,{session:s,method:'PATCH',body:{is_visible:false},allowEmpty:true});
    else if (r.kind === 'file' && fileId(r.id) && fileId(r.file)) {
      const q = new URLSearchParams({file_id:r.file,file_name:r.name,soft_delete:'true'});
      if (r.parent) q.set('parent_directory_id',r.parent);
      result = await api.json('/backend-api/files/library/files/'+r.id+'?'+q,{session:s,method:'DELETE'});
    } else throw new Error('Invalid deletion target.');
    if (result?.success !== true) throw new Error('ChatGPT did not explicitly confirm deletion. Stop and rescan; the last item may have been deleted.');
  }
  async function run(api, original, rows, opts, {stop=()=>false, current=()=>opts.current, progress=()=>{}, delay=sleep, interval=1200}={}) {
    // Re-authenticate in the same tab before any operation. Keep a fixed list;
    // never add candidates during execution or automatically retry mutations.
    let s=await api.session(); ensureAccount(original,s);
    const results=[];
    const checked = new Set();
    if (!rows.length || rows.some(r => checked.has(r.id) || !checked.add(r.id) || !eligible(r,opts))) throw new Error('Invalid reviewed selection. Rescan.');
    if (rows.some(r=>r.kind !== rows[0].kind)) throw new Error('Chats and files must be deleted in separate batches.');
    let liveFiles=null, liveProjects=null;
    if (rows[0].kind === 'file') {
      const live=await scanFiles(api,s,{stop,progress:n=>progress({phase:'recheck-files',n,results}),delay});
      liveFiles=new Map(live.rows.map(r=>[r.id,r]));
    } else liveProjects=await scanProjects(api,s,{stop,delay,progress:(n,m)=>progress({phase:'recheck-projects',n,m,results})});
    for (const r of rows) {
      if (stop()) break;
      try {
        // A fresh session for every mutation prevents account switches from
        // silently retargeting a reviewed job. No credential is persisted.
        s=await api.session(); ensureAccount(original,s);
        if (stop()) break;
        let valid;
        const options={...opts,current:current()};
        if (r.kind==='chat') {
          if(liveProjects.chats.has(r.id))valid=false;
          else {const d=await chatDetail(api,s,r.id);valid=freshChat(r,d,options);}
        } else valid=sameFile(r,liveFiles.get(r.id)) && eligible(r,options);
        if (stop()) break;
        if (r.kind==='chat' && current()===r.id) valid=false;
        if (!valid) results.push({id:r.id,name:r.name,status:'skipped (changed or protected)'});
        else { await remove(api,s,r); results.push({id:r.id,name:r.name,status:'confirmed'}); }
      } catch (error) {
        results.push({id:r.id,name:r.name,status:'not confirmed'});
        progress({phase:'delete',results});
        return {results,error};
      }
      progress({phase:'delete',results});
      if (!stop()) await delay(interval);
    }
    return {results,stopped:stop()};
  }
  const out={timestamp,cutoffDate,association,chatRecord,fileRecord,dateOf,eligible,sameFile,freshChat,client,ensureAccount,scanProjects,chatDetail,scanChats,scanFiles,remove,run,RequestError};
  if (typeof module==='object' && module.exports) module.exports=out;
  root.CGWCleanupCore=out;
})(globalThis);
