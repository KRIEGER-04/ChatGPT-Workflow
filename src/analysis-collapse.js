/* One-shot defaults for native pre-response disclosures, including analysis errors.
 * No changes to message bodies, reasoning text, React ownership, or network. */
(function (root) {
  'use strict';
  const CONTROLS = 'button,[role="button"],details > summary';
  const TURN = '[data-message-role="assistant"],[data-chatgpt-search-unit-key$=":assistant"],[data-role="assistant"][data-turn-id],[data-item-type="agentMessage"][data-item-id],[data-turn-key],[data-turn="assistant"],[data-testid^="conversation-turn-"],[data-message-author-role="assistant"],[data-message-author-role="tool"],[data-content-search-unit-key$=":assistant"],[data-content-search-unit-key$=":tool"],[data-measured-turn]';
  const EXCHANGE = '[data-turn-key],[data-turn="assistant"],[data-testid^="conversation-turn-"],[data-measured-turn]';
  const ANSWER = '[data-assistant-markdown],[data-markdown-text-style],[data-testid="generated-image-gallery"],[data-test-id="generated-image-gallery"],[data-message-role="assistant"],[data-message-author-role="assistant"],[data-content-search-unit-key$=":assistant"],.markdown,.prose';
  const TOOL = '[data-message-author-role="tool"],[data-content-search-unit-key$=":tool"],[class*="group/tool-message"]';
  const FORBIDDEN = '[data-message-role="user"],[data-chatgpt-search-unit-key$=":user"],[data-role="user"],[data-item-type="userMessage"],[data-testid="generated-image-gallery"],[data-test-id="generated-image-gallery"],[data-cgw-ui],nav,aside,footer,form,[data-chatgpt-composer],[contenteditable="true"],[role="dialog"],[role="menu"],[role="listbox"],[role="menuitem"],[data-turn="user"],[data-message-author-role="user"],[data-content-search-unit-key$=":user"],[data-conversation-role="user"],pre,code';
  const MENU = '[aria-haspopup]:not([aria-haspopup="false"]),[role="link"],[role="menuitem"],a[href]';
  const FINAL_CONTENT = '[data-message-role="assistant"],[data-message-role="user"],[data-assistant-markdown],[data-chatgpt-search-unit-key$=":assistant"],[data-chatgpt-search-unit-key$=":user"],[data-testid="generated-image-gallery"],[data-turn="assistant"],[data-message-author-role="assistant"],[data-message-author-role="user"],[data-content-search-unit-key$=":assistant"],[data-content-search-unit-key$=":user"],[data-turn-key],[data-cgw-ui]';
  function isExecutionDisclosure(text) {
    return /^(?:(?:expand|collapse)\s+)?(?:analy[sz]ed|analysis\s+(?:paused(?:\s*[/·-]\s*error)?|error|failed|stopped|interrupted|complete(?:d)?|timed out)|error (?:during|in) analysis)(?:\s+(?:for\s+)?\d+(?:\.\d+)?\s*(?:s|sec(?:onds?)?|m|min(?:utes?)?))?$/i.test((text || '').replace(/\s+/g, ' ').trim());
  }
  function labels(control, owner) {
    const labelled = (control.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean)
      .map(id => control.ownerDocument.getElementById(id));
    return [control.getAttribute('aria-label'), control.textContent,
      labelled.length && labelled.every(n => n && owner.contains(n)) ? labelled.map(n => n.textContent).join(' ') : ''];
  }
  function safePanel(panel, owner, control) {
    return !!panel && panel !== owner && owner.contains(panel) && !panel.contains(control) &&
      !panel.matches(FINAL_CONTENT + ',form,[contenteditable="true"],nav,aside,[role="dialog"],[role="menu"],[role="listbox"]') &&
      !panel.querySelector(FINAL_CONTENT + ',form,[contenteditable="true"]');
  }
  function localPanel(control, owner) {
    const id = (control.getAttribute('aria-controls') || '').trim();
    const target = id && control.ownerDocument.getElementById(id);
    if (safePanel(target, owner, control)) return target;
    // Radix-style disclosures can omit aria-controls. Require a nearby
    // explicitly identified panel or tool panel, never an arbitrary sibling.
    for (let header = control, i = 0; header && header !== owner && i < 3; header = header.parentElement, i++) {
      const panel = header.nextElementSibling;
      if (safePanel(panel, owner, control) && (panel.matches('[role="region"],[data-state="open"],[data-state="closed"],[data-radix-collapsible-content]') ||
          control.closest(TOOL) && panel.querySelector('pre,code,[data-language],[data-code-block]'))) return panel;
    }
    return null;
  }
  function preResponse(control, owner, scope) {
    // A whole exchange can contain user, tool and assistant units. Only
    // disclosures before the FIRST rendered assistant answer are eligible.
    let exchange = owner;
    for (let n = owner.parentElement; n && n !== scope; n = n.parentElement) {
      if (n.matches(EXCHANGE)) { exchange = n; break; }
    }
    const final = [...exchange.querySelectorAll(ANSWER)].find(n => !n.closest(TOOL) && !n.closest(FORBIDDEN));
    if (control.closest(ANSWER) && !control.closest(TOOL)) return false;
    if (final && !final.contains(control) && !(control.compareDocumentPosition(final) & 4)) return false;
    return true;
  }
  function executionControl(control, scope) {
    if (!control?.matches(CONTROLS) || !scope.contains(control) || control.closest(FORBIDDEN) || control.matches(MENU)) return null;
    if (control.form || control.hasAttribute('form')) return null;
    const owner = control.closest(TURN);
    if (!owner || !scope.contains(owner)) return null;
    // A button embedded in an ordinary rendered answer is not a native
    // execution disclosure, even if its generated text says "Analyzed".
    if (control.closest('.markdown,.prose,[data-markdown-text-style],[data-assistant-markdown]') && !control.closest(TOOL)) return null;
    // Known legacy status controls can lack a panel ID. Unknown labels are
    // eligible only with structural evidence of a local disclosure.
    const known = labels(control, owner).some(isExecutionDisclosure);
    if (!known && !control.matches('details > summary,[aria-expanded],[data-state],[aria-controls]') && !control.closest(TOOL)) return null;
    const details = control.matches('details > summary') && control.parentElement.firstElementChild === control &&
      !control.parentElement.querySelector(FINAL_CONTENT + ',form,[contenteditable="true"]');
    const panel = localPanel(control, owner);
    if (control.matches('details > summary') && !details) return null;
    if (!known && !details && !panel) return null;
    // Do not trust a known label pointing at an external or answer panel.
    const controlled = (control.getAttribute('aria-controls') || '').trim();
    if (controlled && !safePanel(control.ownerDocument.getElementById(controlled), owner, control)) return null;
    if (!preResponse(control, owner, scope)) return null;
    return owner;
  }
  function visible(node) {
    if (!node?.isConnected || node.closest('[hidden],[aria-hidden="true"], [inert]') || !node.getClientRects().length) return false;
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    return style.visibility !== 'hidden' && style.visibility !== 'collapse';
  }
  function codePanel(panel, owner) {
    return panel && owner.contains(panel) && !panel.matches(FINAL_CONTENT) && !panel.querySelector(FINAL_CONTENT) &&
      !!panel.querySelector('pre,code,[data-language],[data-code-block]');
  }
  function panelOpen(panel) {
    if (!visible(panel)) return false;
    // A legacy disclosure can keep its code mounted at height:0.
    return panel.getBoundingClientRect().height > 1;
  }
  function disclosureState(control, owner) {
    if (control.matches('details > summary')) {
      const details = control.parentElement;
      if (details.firstElementChild === control) return details.open;
      return null;
    }
    const expanded = control.getAttribute('aria-expanded');
    if (expanded === 'true' || expanded === 'false') return expanded === 'true';
    const state = control.getAttribute('data-state');
    if (state === 'open' || state === 'closed') return state === 'open';
    // Legacy icon/text controls may have no explicit ARIA state. Require a
    // code-bearing panel in the SAME turn, not the next assistant answer.
    const local = localPanel(control, owner);
    if (local) return panelOpen(local);
    const panelId = (control.getAttribute('aria-controls') || '').trim();
    if (panelId) {
      const panel = control.ownerDocument.getElementById(panelId);
      if (codePanel(panel, owner) && !panel.contains(control)) return panelOpen(panel);
    }
    for (let header = control, i = 0; header && header !== owner && i < 3; header = header.parentElement, i++) {
      const panel = header.nextElementSibling;
      if (codePanel(panel, owner) && (control.closest(TOOL) || panel.style.height === 'auto' || panel.style.height === '0px')) return panelOpen(panel);
    }
    return null; // Never toggle a control when its current state is unknown.
  }
  function controller() {
    let enabled = false, route = '', handled = new WeakMap();
    // Nodes may be reused by the virtual timeline: distinguish their owner
    // by stable turn/unit markers as well as their actual element identity.
    const identity = owner => ['data-turn-key','data-turn-id','data-message-id','data-content-search-unit-key','data-chatgpt-search-unit-key','data-item-id','id'].map(k => owner.getAttribute(k) || '').join('|');
    function seen(control, owner) { const old = handled.get(control); return old?.owner === owner && old.key === identity(owner); }
    function mark(control, owner) { handled.set(control, {owner, key: identity(owner)}); }
    function onClick(event) {
      if (!enabled || !event.isTrusted || event.button !== 0) return;
      const control = event.target?.closest?.(CONTROLS);
      if (!control) return;
      // A closed native disclosure can unmount its panel entirely. A trusted
      // click must still count as manual, even before aria-controls resolves.
      // This path never clicks or modifies native controls; it only records
      // user intent so a subsequent scan cannot undo it.
      const scope = root.CGWDOM.conversationScope();
      const owner = control.closest(TURN);
      if (owner && scope.contains(owner)) mark(control, owner);
    }
    document.addEventListener('click', onClick, true);
    function scan(active, url) {
      if (route !== url || enabled !== !!active) { route = url; handled = new WeakMap(); }
      enabled = !!active;
      if (!enabled || document.hidden || !document.body) return;
      const scope = root.CGWDOM.conversationScope();
      for (const control of scope.querySelectorAll(CONTROLS)) {
        // Fast path: skip ordinary buttons before reading style/layout.
        const owner = executionControl(control, scope);
        if (!owner || seen(control, owner) || control.matches(':disabled,[disabled],[aria-disabled="true"]') || !visible(control)) continue;
        if (disclosureState(control, owner) !== true) continue;
        // Mark BEFORE clicking: a React rerender or an unresponsive toggle
        // must not create a repeated synthetic-click loop.
        mark(control, owner);
        control.click();
      }
    }
    function labelChanged(node) {
      // Detect a transition into a known analysis status when React edits a text node
      // without adding children. Avoid rescans for streamed answer tokens.
      if (!node?.closest || !isExecutionDisclosure(node.textContent)) return false;
      return !!node.closest(CONTROLS) || !!(node.id && node.parentElement?.querySelector('button[aria-labelledby],[role="button"][aria-labelledby]'));
    }
    return { scan, labelChanged };
  }
  root.CGWAnalysisCollapse = { controller };
})(globalThis);
