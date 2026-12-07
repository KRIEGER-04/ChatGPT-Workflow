/* Pure shared logic. No DOM or extension APIs. */
(function (root) {
  'use strict';
  const ORIGIN = 'https://chatgpt.com';
  const TREE = 'cgw:tree', SETTINGS = 'cgw:settings', SESSION = 'cgw:branch-session';
  const DEFAULTS = Object.freeze({ newTabs: true, messages: true, bookmarks: true, workpoints: true, modelLabels: true, messageTimes: true, messageCount: true, collapseAnalyzed: true, pairResolve: true, sections: true, branches: true, keepParent: true, tst: true });
  const TTL = 45000;
  function safeUrl(value, base = ORIGIN) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const u = new URL(value, base);
      return u.origin === ORIGIN && !u.username && !u.password ? u : null;
    } catch { return null; }
  }
  function chat(value) {
    const u = safeUrl(value);
    if (!u) return null;
    const m = u.pathname.match(/^\/(?:g\/([A-Za-z0-9_-]{1,240})\/)?c\/([A-Za-z0-9_-]{1,160})\/?$/);
    return m ? { id: m[2], url: ORIGIN + u.pathname.replace(/\/$/, '') } : null;
  }
  // Workflow storage identity, separate from branch/deletion semantics.
  // Cloud task IDs must never be treated as conversation IDs.
  function sessionInfo(value) {
    const normal = chat(value);
    if (normal) return normal;
    const u = safeUrl(value);
    if (!u) return null;
    const path = u.pathname.replace(/\/$/, '');
    const task = path.match(/^\/(?:codex\/(?:cloud\/)?tasks|remote)\/(task_[A-Za-z0-9_-]{1,150})$/);
    if (task) return { id: 'codex-task:' + task[1], url: ORIGIN + path, surface: 'codex-cloud' };
    const thread = path.match(/^\/(work|codex)(?:\/(?:c|conversations|threads))?\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i);
    if (thread) return { id: thread[2], url: ORIGIN + path, surface: thread[1] };
    const remote = path.match(/^\/remote\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i);
    if (remote) return { id: 'remote-thread:' + remote[1], url: ORIGIN + path, surface: 'remote-thread' };
    return null;
  }
  function navigable(value) {
    const u = safeUrl(value);
    if (!u) return null;
    if (chat(u.href) || /^\/(?:g\/[A-Za-z0-9_-]{1,240}(?:\/project)?\/?|new\/?|)$/.test(u.pathname)) return u.href;
    if (/^\/(?:codex|projects?|work|gpts|library|space|images|apps|plugins|atlas|search|share|tasks|explore)(?:\/[A-Za-z0-9_.~-]+)*\/?$/.test(u.pathname)) return pageUrl(u.href);
    return null;
  }
  // Explicit site page URLs, not endpoint, authentication or account actions.
  function pageUrl(value, base = ORIGIN) {
    const u = safeUrl(value, base);
    if (!u || u.pathname.includes('%') || /(?:^|\/)(?:backend-api(?:-anon)?|api|auth|oauth|logout|signout|sign-out|login|signup|delete|remove|archive|unsubscribe|redirect|callback|cdn-cgi)(?:\/|$)/i.test(u.pathname)) return null;
    if (!/^\/(?:[A-Za-z0-9_.~-]+\/)*[A-Za-z0-9_.~-]*$/.test(u.pathname)) return null;
    return u.href;
  }
  const HANDOFF_TTL = 120000, HANDOFF = 'cgw:tab-handoffs';
  function messageKey(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 500 && !/^\d+$/.test(value) ? value : null;
  }
  function resolvedKey(id) { return 'cgw:resolved:' + id; }
  function bookmarksKey(id) { return 'cgw:bookmarks:' + id; }
  function bookmarkId(key) { return !!messageKey(key) && /^(user|assistant):.+$/s.test(key); }
  function bookmarkRecord(value) {
    if (!value || !bookmarkId(value.key)) return null;
    const role = value.key.split(':', 1)[0];
    const label = typeof value.label === 'string' ? value.label.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const fraction = typeof value.fraction === 'number' && Number.isFinite(value.fraction) ? Math.min(1, Math.max(0, value.fraction)) : null;
    const anchor = value.anchor && ['data-turn-key','data-turn-id','data-measured-turn','data-item-id','data-message-id'].includes(value.anchor.attr) && messageKey(value.anchor.value)
      ? { attr: value.anchor.attr, value: value.anchor.value } : null;
    return { key: value.key, label: label || (role === 'user' ? 'Your message' : 'Assistant message'), fraction, anchor };
  }
  function readBookmarks(value) {
    const map = new Map();
    if (Array.isArray(value)) for (const entry of value) {
      const record = bookmarkRecord(entry);
      if (record && !map.has(record.key)) map.set(record.key, record);
    }
    return [...map.values()];
  }
  function updateBookmarks(previous, mode, value) {
    const records = readBookmarks(previous);
    if (!bookmarkId(value?.key)) throw new Error('Invalid bookmark identity.');
    if (mode === 'remove') return records.filter(record => record.key !== value.key);
    if (mode !== 'add') throw new Error('Invalid bookmark operation.');
    if (records.some(record => record.key === value.key)) return records;
    if (records.length >= 2000) throw new Error('Bookmark limit reached for this conversation.');
    return [bookmarkRecord(value), ...records];
  }
  // Independent fields in a single per-conversation record. Background writes
  // are serialized so editing a note cannot overwrite a concurrent resume mark.
  const NOTE_LIMIT = 2000;
  function workpointKey(id) { return 'cgw:workpoint:' + id; }
  // Resume records remain backward-compatible with v0.4.7 message records.
  function resumeRecord(value) {
    const record = bookmarkRecord(value);
    if (!record) return null;
    if (value.section == null) return record;
    if (!validSectionKey(value.section) || !record.key.startsWith('assistant:')) return null;
    const ancestors = Array.isArray(value.ancestors) ? [...new Set(value.ancestors.filter(validSectionKey))].slice(0, 6) : [];
    return { ...record, section: value.section, ancestors };
  }
  function resumeIdentity(record) { return record?.section || record?.key || null; }
  function resumeBlocked(record, resolved = [], completed = []) {
    const done = completed instanceof Set ? completed : new Set(completed);
    const hidden = resolved instanceof Set ? resolved : new Set(resolved);
    return !!record && (hidden.has(record.key) || !!record.section &&
      [record.section, ...(record.ancestors || [])].some(k => done.has(k)));
  }
  function clearCompletedResume(previous, resolved = [], completed = []) {
    const next = readWorkpoint(previous);
    if (resumeBlocked(next.resume, resolved, completed)) next.resume = null;
    return next;
  }
  function readWorkpoint(value) {
    return {
      resume: resumeRecord(value?.resume),
      note: typeof value?.note === 'string' ? value.note.slice(0, NOTE_LIMIT).trim() : ''
    };
  }
  function updateWorkpoint(previous, mode, value, expected) {
    const next = readWorkpoint(previous);
    if (mode === 'set-resume') {
      const record = resumeRecord(value);
      if (!record) throw new Error('Invalid resume point.');
      next.resume = record;
    } else if (mode === 'clear-resume') {
      if (!expected || resumeIdentity(next.resume) !== expected) throw new Error('Resume point changed in another tab. Try again.');
      next.resume = null;
    } else if (mode === 'set-note') {
      if (typeof value !== 'string' || value.length > NOTE_LIMIT) throw new Error('Next action must be at most ' + NOTE_LIMIT + ' characters.');
      if (expected !== next.note) throw new Error('Next action changed in another tab. Copy your draft if needed, then Cancel and Edit to see the latest note.');
      next.note = value.trim();
    } else throw new Error('Invalid workpoint operation.');
    return next;
  }
  function completedKey(id) { return 'cgw:completed:' + id; }
  // Stable under unrelated heading insertions and message virtualization.
  // Hash the outline identity rather than storing readable heading text.
  function sectionKey(message, outline, occurrence) {
    if (!messageKey(message) || !Array.isArray(outline) || !outline.length || !Number.isSafeInteger(occurrence) || occurrence < 0) return null;
    const value = JSON.stringify([message, outline, occurrence]);
    let hash = 0xcbf29ce484222325n;
    for (let i = 0; i < value.length; i++) {
      hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(i))) * 0x100000001b3n);
    }
    return 'section:' + hash.toString(16).padStart(16, '0');
  }
  function validSectionKey(key) { return typeof key === 'string' && /^section:[0-9a-f]{16}$/.test(key); }
  function title(value, id) {
    const t = typeof value === 'string' ? value.trim().replace(/\s*[-–|]\s*ChatGPT\s*$/i, '').slice(0, 220) : '';
    return t && !/^chatgpt$/i.test(t) ? t : 'Chat ' + id.slice(0, 8);
  }
  function isFallbackTitle(value, id) { return value === title('', id); }
  function node(tree, info, rawTitle) {
    const old = Object.hasOwn(tree, info.id) ? tree[info.id] : {};
    const nextTitle = title(rawTitle, info.id);
    return { ...old, id: info.id, url: info.url, title: isFallbackTitle(nextTitle, info.id) && old.title ? old.title : nextTitle };
  }
  function wouldCycle(tree, child, parent) {
    const seen = new Set([child]);
    while (parent) {
      if (seen.has(parent)) return true;
      seen.add(parent);
      parent = Object.hasOwn(tree, parent) ? tree[parent].parent : null;
    }
    return false;
  }
  function link(tree, child, parent, options = {}) {
    if (!child || !parent || wouldCycle(tree, child.id, parent.id)) throw new Error('That relationship would create a cycle.');
    const next = { ...tree };
    // Define via computed keys to avoid special object property names.
    const p = node(tree, parent, options.parentTitle);
    const c = { ...node(tree, child, options.childTitle), parent: parent.id, method: options.method || 'manual' };
    if (options.point) c.point = messageKey(options.point); else delete c.point;
    return { ...next, [parent.id]: p, [child.id]: c };
  }
  function unlink(tree, id) {
    if (!Object.hasOwn(tree, id)) return tree;
    const n = { ...tree[id] };
    delete n.parent; delete n.method; delete n.point;
    return { ...tree, [id]: n };
  }
  function family(tree, id) {
    if (!Object.hasOwn(tree, id)) return [];
    let root = id;
    const seen = new Set();
    while (tree[root]?.parent && Object.hasOwn(tree, tree[root].parent) && !seen.has(root)) {
      seen.add(root); root = tree[root].parent;
    }
    const children = new Map();
    for (const n of Object.values(tree)) {
      if (!n.parent) continue;
      if (!children.has(n.parent)) children.set(n.parent, []);
      children.get(n.parent).push(n);
    }
    const result = [], visited = new Set();
    const stack = [[root, 0]];
    while (stack.length) {
      const [key, depth] = stack.pop();
      if (visited.has(key) || !Object.hasOwn(tree, key)) continue;
      visited.add(key); result.push({ ...tree[key], depth });
      const descendants = children.get(key) || [];
      for (let i = descendants.length - 1; i >= 0; i--) stack.push([descendants[i].id, depth + 1]);
    }
    return result;
  }
  function updateResolved(previous, mode, keys = []) {
    const set = new Set((Array.isArray(previous) ? previous : []).filter(messageKey));
    if (mode === 'clear') return [];
    if (mode !== 'add' && mode !== 'remove') throw new Error('Invalid resolve operation.');
    for (const k of keys) if (messageKey(k)) mode === 'add' ? set.add(k) : set.delete(k);
    return [...set];
  }
  function range(keys, a, b) {
    const i = keys.indexOf(a), j = keys.indexOf(b);
    return i < 0 || j < 0 ? null : keys.slice(Math.min(i, j), Math.max(i, j) + 1);
  }
  function runs(keys, resolved, breakBefore = new Set()) {
    const result = [];
    let run = [];
    for (const k of keys) {
      if (breakBefore.has(k) && run.length) { result.push(run); run = []; }
      if (resolved.has(k)) run.push(k);
      else if (run.length) { result.push(run); run = []; }
    }
    if (run.length) result.push(run);
    return result;
  }
  // Only pair a user turn with the immediately adjacent assistant turn.
  // Do not guess across a missing, unrecognized, or virtualized message.
  function expandPairs(rows, keys) {
    const chosen = new Set(keys);
    for (let i = 1; i < rows.length; i++) {
      const prompt = rows[i - 1], answer = rows[i];
      if (answer.adjacentToPrevious && prompt.role === 'user' && answer.role === 'assistant' &&
          (chosen.has(prompt.key) || chosen.has(answer.key))) {
        chosen.add(prompt.key); chosen.add(answer.key);
      }
    }
    return rows.filter(row => chosen.has(row.key)).map(row => row.key);
  }
  function candidate(intent, event, now = Date.now()) {
    return !!(intent && event && event.chat && event.chat.id !== intent.parent.id &&
      now - intent.at <= TTL && event.at >= intent.at - 1000 && event.at <= intent.at + TTL &&
      (event.tabId === intent.source || event.source === intent.source));
  }
  const api = { ORIGIN, TREE, SETTINGS, SESSION, DEFAULTS, TTL, HANDOFF, HANDOFF_TTL, safeUrl, chat, sessionInfo, navigable, pageUrl, messageKey, resolvedKey, completedKey, bookmarksKey, bookmarkId, bookmarkRecord, readBookmarks, updateBookmarks, NOTE_LIMIT, workpointKey, readWorkpoint, updateWorkpoint, resumeRecord, resumeIdentity, resumeBlocked, clearCompletedResume, sectionKey, validSectionKey, title, node, link, unlink, family, wouldCycle, updateResolved, range, runs, expandPairs, candidate };
  root.CGW = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
