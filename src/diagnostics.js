/* Independent content-script health probe. Loaded before the main scripts. */
(function () {
  'use strict';
  const status = { stage: 'loading', background: 'checking', rows: 0, conversation: false, messagesEnabled: true };
  let badge;
  function draw() {
    if (status.stage === 'running') { badge?.remove(); return; }
    if (!document.body) return;
    if (!badge?.isConnected) {
      badge = document.createElement('div');
      badge.id = 'cgw-startup-status';
      badge.setAttribute('data-cgw-ui', '');
      badge.setAttribute('role', 'status');
      Object.assign(badge.style, { position: 'fixed', top: '72px', right: '16px', zIndex: '2147483001', background: 'Canvas', color: 'CanvasText', border: '1px solid currentColor', padding: '7px 12px', borderRadius: '8px', font: '13px system-ui, sans-serif', maxWidth: 'min(300px, calc(100vw - 32px))', boxSizing: 'border-box' });
      document.body.append(badge);
    }
    badge.textContent = status.stage === 'loading' ? 'Workflow · loading…' : 'Workflow · startup incomplete. Check the extension popup.';
  }
  globalThis.CGW_BOOT = {
    status,
    ready(rows, conversation, messagesEnabled, sections = 0, sectionsEnabled = false) {
      Object.assign(status, { stage: 'running', rows, conversation, messagesEnabled, sections, sectionsEnabled });
      badge?.remove();
    }
  };
  browser.runtime.onMessage.addListener(msg => {
    if (msg?.type === 'cgw-content-health') return Promise.resolve({ ...status });
    return undefined;
  });
  if (document.body) draw(); else document.addEventListener('DOMContentLoaded', draw, { once: true });
  setTimeout(() => { if (status.stage !== 'running') { status.stage = 'startup incomplete'; draw(); } }, 4000);
  browser.runtime.sendMessage({ type: 'diagnostics' }).then(r => {
    status.background = r?.ok && r.value?.sessionStorage ? 'ready' : (r?.error || 'unavailable');
  }).catch(error => { status.background = error.message || 'unavailable'; }).finally(() => {
    window.dispatchEvent(new Event('cgw-health-change'));
  });
})();
