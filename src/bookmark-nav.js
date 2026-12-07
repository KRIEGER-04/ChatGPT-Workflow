/* Local-only exact-identity navigation. Scroll hints never establish identity. */
(function (root) {
  'use strict';
  const C = root.CGW, D = root.CGWDOM;
  const ignored = '[data-cgw-ui],button,[role="button"],nav,aside,svg,.sr-only,[aria-hidden="true"],script,style';
  const nativeHidden = '[hidden],[aria-hidden="true"],[inert]';
  const toolUnit = '[data-message-author-role="tool"],[data-content-search-unit-key$=":tool"],[class*="group/tool-message"]';
  const anchorAttrs = ['data-turn-key','data-turn-id','data-measured-turn','data-item-id','data-message-id'];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function messageNode(row) {
    const role = row.role;
    const units = [row.el, ...row.el.querySelectorAll('[data-message-author-role],[data-content-search-unit-key],[data-chatgpt-search-unit-key],[data-message-role]')];
    const unit = units.find(n => n.getAttribute('data-message-author-role') === role || n.getAttribute('data-content-search-unit-key')?.endsWith(':' + role) || n.getAttribute('data-chatgpt-search-unit-key')?.endsWith(':' + role) || n.getAttribute('data-message-role')===role) || row.el;
    // Navigate to the prompt/final answer, not the surrounding exchange or
    // its potentially very tall pre-answer tool/reasoning area.
    const selector = role === 'assistant' ? '[data-response-body],.markdown,.prose,[data-markdown-text-style],[data-assistant-markdown],[data-testid="generated-image-gallery"],[data-test-id="generated-image-gallery"]' : '[data-user-message-bubble],[data-user-message-copy]';
    const candidates = [unit, ...unit.querySelectorAll(selector)].filter(n => n.matches(selector) && !n.closest(ignored + ',' + nativeHidden + ',' + toolUnit) && n.getClientRects().length);
    return (role === 'assistant' && candidates.find(n => n.matches('[data-response-body]'))) || candidates[0] || unit;
  }
  function excerpt(row) {
    const content = messageNode(row), walker = document.createTreeWalker(content, 4);
    let text = '', n;
    while ((n = walker.nextNode()) && text.length < 140) {
      if (!n.parentElement?.closest(ignored)) {
        const chunk = n.nodeValue.replace(/\s+/g, ' ').trim();
        if (chunk) text += (text ? ' ' : '') + chunk.slice(0, 141 - text.length);
      }
    }
    return text.length > 120 ? text.slice(0, 119).trimEnd() + '…' : text || (row.role==='assistant' && row.el.querySelector('[data-testid="generated-image-gallery"],[data-test-id="generated-image-gallery"]') ? 'Generated image' : '');
  }
  function exactRow(rows, key) {
    const matches = rows.filter(r => r.key === key && r.el.isConnected && !r.el.closest(nativeHidden));
    // Never select a different message just because it shares a turn wrapper
    // or visible excerpt. Native-hidden copies are not navigation targets.
    return matches.length === 1 ? matches[0] : null;
  }
  function scrollable(n) { return n?.nodeType === 1 && n.clientHeight >= 40 && /^(auto|scroll|overlay)$/.test(getComputedStyle(n).overflowY); }
  function scroller(rows, target = null) {
    const scope = D.conversationScope();
    const visible = rows.find(r => r.shell.getClientRects().length && !r.el.closest(nativeHidden));
    const first = target?.parentElement || visible?.el?.parentElement || rows[0]?.el?.parentElement || (scope.nodeType === 1 ? scope : null);
    let fallback = null;
    for (let n = first; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (!scrollable(n)) continue;
      if (n.scrollHeight > n.clientHeight + 2) return n;
      fallback ||= n;
    }
    if (fallback) return fallback;
    if (scope.nodeType === 1) {
      const named = [scope, ...scope.querySelectorAll('#thread-scroll-container,[data-app-action-timeline-scroll]')].find(n => scrollable(n) && !n.closest(nativeHidden));
      if (named && (!target || named.contains(target))) return named;
    }
    return document.scrollingElement;
  }
  function limits(container) {
    const size = Math.max(0, container.scrollHeight - container.clientHeight);
    return getComputedStyle(container).flexDirection === 'column-reverse' ? [-size, 0] : [0, size];
  }
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  function fraction(container, y = container.scrollTop) { const [lo,hi] = limits(container); return hi > lo ? clamp((y-lo)/(hi-lo),0,1) : 0; }
  function atFraction(container, f) { const [lo,hi] = limits(container); return lo + clamp(f,0,1)*(hi-lo); }
  function viewportTop(container) { return container === document.scrollingElement ? 0 : container.getBoundingClientRect().top + container.clientTop; }
  function view(container) {
    const origin = viewportTop(container), top = Math.max(0, origin), bottom = Math.min(window.innerHeight, origin + container.clientHeight);
    return { origin, top, bottom, height: Math.max(0,bottom-top) };
  }
  function topOf(node, container) { return container.scrollTop + node.getBoundingClientRect().top - viewportTop(container); }
  function setScroll(container, y) { const [lo,hi] = limits(container); container.scrollTo({ top: clamp(y,lo,hi), behavior: 'instant' }); }
  function capture(row, rows, heading = null) {
    const node = heading || messageNode(row), container = scroller(rows,node);
    const pos = container ? fraction(container,topOf(node,container)) : null;
    let anchor = null;
    for (let n = row.el; n && n !== D.conversationScope(); n = n.parentElement) {
      for (const attr of anchorAttrs) {
        const value = n.getAttribute(attr);
        if (C.messageKey(value)) { anchor = { attr, value }; break; }
      }
      if (anchor) break;
    }
    return C.bookmarkRecord({ key: row.key, label: excerpt(row), fraction: pos, anchor });
  }
  function findAnchor(record) {
    const scope = D.conversationScope();
    const raw = record.key.slice(record.key.indexOf(':')+1);
    const hints = [...(record.anchor ? [record.anchor] : []), ...['data-message-id','data-turn-id','data-turn-key'].map(attr=>({attr,value:raw}))];
    for (const {attr,value} of hints) {
      if (![...anchorAttrs,'data-message-id'].includes(attr)) continue;
      const matches = [...scope.querySelectorAll(`[${attr}]`)].filter(n => n.getAttribute(attr) === value && !n.closest(nativeHidden + ',[data-cgw-ui]') && n.getClientRects().length);
      if (matches.length === 1) return matches[0];
    }
    return null;
  }
  // Saved positions and persistent wrappers are fast paths, not identities.
  // Probe both ends early (lazy history often loads only at an edge), then
  // interleave overlapping viewports in both directions. A slow direction
  // cannot monopolize the entire budget. No private API or history mutation.
  async function seek(record, { getRows = D.turns, alive = () => true, timeout = 25000, settle = 220, report = null, match = rows=>exactRow(rows,record.key) } = {}) {
    const deadline = performance.now() + timeout;
    const live = () => alive() && performance.now() < deadline;
    let rows = getRows();
    const exact = () => match(rows);
    if (!live()) return null;
    if (exact()) { if (report) report.mountedAtStart = true; return exact(); }
    let container = scroller(rows);
    if (!container) return null;
    if (report) report.scrollOwner = container === document.scrollingElement ? 'document' : container.matches('[data-app-action-timeline-scroll]') ? 'timeline' : container.id === 'thread-scroll-container' ? 'thread' : 'ancestor';
    const refresh = async (ms = settle) => {
      await pause(Math.min(ms,Math.max(0,deadline-performance.now())));
      if (!live()) return null;
      rows = getRows();
      const next = scroller(rows);
      if (next) container = next;
      if (report) report.probes = (report.probes || 0) + 1;
      return exact();
    };
    const originalFraction = fraction(container);
    let start = record.fraction ?? originalFraction;
    const anchor = findAnchor(record);
    if (anchor) {
      if (report) report.anchorFound = true;
      container = scroller(rows,anchor) || container;
      setScroll(container,topOf(anchor,container) - container.clientHeight*.25);
      let found = await refresh(settle * 2);
      if (found || !live()) return found;
      found = await refresh(settle * 2);
      if (found || !live()) return found;
      start = fraction(container);
    }
    async function probe(f, ms=settle) {
      if (!live()) return null;
      setScroll(container,atFraction(container,f));
      return refresh(ms);
    }
    function step() { const [lo,hi]=limits(container); return Math.min(1,Math.max(48,container.clientHeight*.75)/Math.max(1,hi-lo)); }
    let found = await probe(start,settle*2);
    if (found || !live()) return found;
    // Small symmetric neighbourhood before trying the boundaries.
    for (let i=1; i<=3 && live(); i++) for (const dir of [-1,1]) {
      const f=start+dir*i*step(); if (f<0 || f>1) continue;
      found=await probe(f); if (found || !live()) return found;
    }
    // Wait across multiple asynchronous load/measurement cycles at each edge.
    // A single 220ms wait is insufficient for native lazy prepend.
    for (const edge of start > .5 ? [1,0] : [0,1]) {
      if (!live()) return null;
      let stable=0, prior=null;
      for (let i=0; i<8 && live(); i++) {
        found=await probe(edge, Math.max(120,settle*2));
        if (found || !live()) return found;
        const signature=[container.scrollHeight,rows[0]?.key,rows.at(-1)?.key].join('|');
        stable=signature===prior?stable+1:0; prior=signature;
        if (stable>=2) break;
      }
    }
    // Expand continuously from both sides of the saved position. Recompute
    // the fraction step if native virtualization changes the total height.
    let left=start,right=start;
    while (live() && (left>0 || right<1)) {
      if (left>0) { left=Math.max(0,left-step()); found=await probe(left); if (found || !live()) return found; }
      if (right<1) { right=Math.min(1,right+step()); found=await probe(right); if (found || !live()) return found; }
    }
    return null;
  }
  // Capture a visible exact message and its pixel offset. This is preferable
  // to restoring a raw scrollTop after native history prepends or collapses.
  function snapshot(rows = D.turns()) {
    const container = scroller(rows);
    if (!container) return null;
    const bounds=view(container);
    const row=rows.find(r=>{ const b=r.shell.getBoundingClientRect(); return r.shell.getClientRects().length && b.bottom>bounds.top+20 && b.top<bounds.bottom; });
    return { container, top:container.scrollTop, fraction:fraction(container), bottom:limits(container)[1]-container.scrollTop, height:container.scrollHeight, key:row?.key || null, offset:row?row.shell.getBoundingClientRect().top-bounds.origin:0 };
  }
  async function restore(saved, { alive=()=>true, getRows=D.turns }={}) {
    if (!saved || !alive()) return false;
    let rows=getRows(), container=scroller(rows) || saved.container;
    if (!container?.isConnected) return false;
    const align=()=>{
      rows=getRows(); const r=saved.key && exactRow(rows,saved.key);
      if (!r || !r.shell.getClientRects().length) return false;
      container=scroller(rows,r.shell)||container;
      setScroll(container,topOf(r.shell,container)-saved.offset);
      return true;
    };
    if (align()) { await pause(100); if(alive()) align(); return alive(); }
    const options=[saved.top,atFraction(container,saved.fraction),limits(container)[1]-saved.bottom];
    // If earlier history was prepended, try preserving distance from bottom.
    if (container.scrollHeight>saved.height && saved.bottom<saved.height/2) options.reverse();
    for(const top of options){
      if(!alive())return false;
      setScroll(container,top); await pause(180);
      if(!alive())return false;
      if(align()) { await pause(100); if(alive())align(); return alive(); }
    }
    if(alive())setScroll(container,container.scrollHeight===saved.height?saved.top:atFraction(container,saved.fraction));
    return false;
  }
  // Locating a DOM node is NOT a successful jump. Reacquire the exact target
  // after every layout/virtualization update and verify its viewport position.
  // No smooth animation, native scrollIntoView races, or whole-exchange target.
  async function land(getTarget,{alive=()=>true,timeout=4500,settle=100,stableFor=650,report=null}={}) {
    const deadline=performance.now()+timeout;
    let since=null, lastNode=null, lastTop=null, missing=0, lastReason='target-unmounted';
    while(alive() && performance.now()<deadline){
      const target=getTarget();
      if(!target?.node?.isConnected || !target.node.getClientRects().length || target.node.closest(nativeHidden)){
        since=null;lastNode=null;lastTop=null;
        if(++missing >= (target?.reason==='heading-missing' ? 15 : 5)) return {ok:false,reason:target?.reason||lastReason};
        await pause(settle);continue;
      }
      missing=0;
      const {node,row}=target, container=scroller([row],node);
      if(!container?.isConnected)return {ok:false,reason:'scroll-owner-missing'};
      const bounds=view(container), rect=node.getBoundingClientRect();
      const inset=Math.min(80,Math.max(8,bounds.height*.16));
      const [lo,hi]=limits(container), desired=clamp(container.scrollTop+rect.top-bounds.top-inset,lo,hi);
      const visible=bounds.height>24 && rect.top>=bounds.top-2 && rect.top<bounds.bottom-18 && rect.bottom>bounds.top+2;
      if(report){report.landChecks=(report.landChecks||0)+1;report.targetVisible=visible;}
      if(Math.abs(desired-container.scrollTop)>3){
        setScroll(container,desired);since=null;lastReason='layout-shift';
      } else if(visible){
        if(lastNode!==node || lastTop==null || Math.abs(rect.top-lastTop)>3)since=performance.now();
        since??=performance.now();
        if(performance.now()-since>=stableFor)return {ok:true,target};
      } else {
        since=null;lastReason='target-outside-viewport';
      }
      lastNode=node;lastTop=rect.top;
      await pause(settle);
    }
    return {ok:false,reason:alive()?lastReason:'cancelled'};
  }
  root.CGWBookmarkNav = { capture, seek, scroller, excerpt, exactRow, messageNode, snapshot, restore, land };
})(globalThis);
