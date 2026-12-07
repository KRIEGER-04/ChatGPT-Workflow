/* Explicit user-initiated native branch handoff. No composer or prompt submission code. */
(function (root) {
  'use strict';
  const C = root.CGW, D = root.CGWDOM, B = root.CGWBookmarkNav;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const ACTION = 'button,[role="button"],[role="menuitem"],a';
  function toast(text) {
    if (!document.body) return;
    const old = document.querySelector('[data-cgw-handoff-status]'); old?.remove();
    const box = document.createElement('div'); box.setAttribute('data-cgw-ui',''); box.setAttribute('data-cgw-handoff-status',''); box.setAttribute('role','status');
    const label = document.createElement('div'); label.textContent = text; box.append(label);
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Dismiss'; close.addEventListener('click', e => { e.stopPropagation(); box.remove(); }); box.append(close);
    document.body.append(box);
    setTimeout(() => box.remove(), 12000);
  }
  async function waitFor(fn, alive, ms=10000) {
    const end = Date.now()+ms;
    while (alive() && Date.now()<end) { const found = fn(); if (found) return found; await sleep(100); }
    return null;
  }
  async function replayBranch(job, ctx, alive) {
    const record = C.bookmarkRecord(job.record);
    if (!record) return;
    const rowsReady = await waitFor(() => D.turns().length > 0, alive, 20000);
    if (!rowsReady || !alive()) { ctx.report('Could not load the branch point. Original chat is unchanged.'); return; }
    ctx.reveal(record.key);
    const row = await B.seek(record, {alive, timeout: 25000});
    if (!row || !alive()) { ctx.report('Branch point not found. Original chat is unchanged.'); return; }
    ctx.reveal(record.key);
    const rowNow = () => D.turns().find(r => r.key === record.key);
    rowNow()?.shell.scrollIntoView({block:'center',behavior:'instant'});
    const more = await waitFor(() => { const r = rowNow(); return r && D.moreForRow(r); }, alive, 5000);
    if (!more || !alive()) { ctx.report('Branch point located. Open its More menu and choose Branch manually.'); return; }
    const menus = () => [...document.querySelectorAll('[role="menu"]')].filter(D.visibleControl);
    if (menus().length) { ctx.report('Another menu is open. Choose the branch manually at the located message.'); return; }
    // Radix-like menus may listen to pointerdown, not click. Restrict this
    // to the exact message-owned More control; never replay other commands.
    if (typeof PointerEvent === 'function') more.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,button:0,pointerType:'mouse',isPrimary:true}));
    await sleep(120);
    if (!alive()) return;
    if (!menus().length && more.getAttribute('aria-expanded') !== 'true') more.click();
    const action = await waitFor(() => {
      const ms = menus();
      if (ms.length !== 1) return null;
      const menu = ms[0], controlled = more.getAttribute('aria-controls'), labelled = menu.getAttribute('aria-labelledby');
      if (controlled && menu.id && menu.id !== controlled || labelled && more.id && !labelled.split(/\s+/).includes(more.id)) return null;
      const options = [...menu.querySelectorAll(ACTION)].filter(n => D.branchKind(n) === job.branch && D.visibleControl(n));
      return options.length === 1 ? options[0] : null;
    }, alive, 3500);
    if (!action || !alive() || !rowNow() || !more.isConnected) { ctx.report('Branch point located. Choose the native Branch command manually.'); return; }
    if (ctx.config().branches) {
      try { await ctx.send('branch-intent',{url:job.parent.url,title:document.title,point:record.key,at:Date.now()}); }
      catch { ctx.report('Branch tracking unavailable. Choose the native Branch command manually.'); return; }
    }
    if (!alive() || !D.visibleControl(action) || D.branchKind(action) !== job.branch) { if (ctx.config().branches) ctx.send('cancel-branch').catch(()=>{}); return; }
    action.click(); // use ChatGPT's own branch creation action; never retry
  }
  async function consume(ctx) {
    let job;
    try { job = await ctx.send('take-handoff'); } catch { return; }
    if (!job || job.kind !== 'branch' || !Number.isFinite(job.expires) || job.expires < Date.now()) return;
    let interrupted = false;
    const cancel = e => { if (e.isTrusted) interrupted = true; };
    for (const e of ['pointerdown','keydown','drop','paste','wheel']) window.addEventListener(e,cancel,true);
    const initial = ctx.current();
    const alive = () => !interrupted && Date.now() < job.expires && ctx.current() === initial && C.chat(initial)?.url === job.parent?.url && ctx.config().newTabs;
    try { await replayBranch(job,ctx,alive); }
    catch (e) { ctx.report('Could not replay the branch. Use the native branch menu manually.'); }
    finally { for (const e of ['pointerdown','keydown','drop','paste','wheel']) window.removeEventListener(e,cancel,true); }
  }
  root.CGWHandoff = { consume, toast };
})(globalThis);
