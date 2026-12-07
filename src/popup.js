'use strict';
const fields = Object.keys(CGW.DEFAULTS).map(id => document.getElementById(id));
const status = document.getElementById('status');
function paint(values) {
  for (const field of fields) field.checked = !!values[field.id];
  document.getElementById('pairResolve').disabled = !values.messages;
  document.getElementById('keepParent').disabled = !values.branches;
  document.getElementById('tst').disabled = !values.branches;
}
async function request(values) {
  const r = await browser.runtime.sendMessage({ type: 'settings', values });
  if (!r?.ok) throw new Error(r?.error || 'Background unavailable');
  return r.value;
}
(async () => {
  for (const f of fields) f.disabled = true;
  try {
    const values = await request();
    for (const f of fields) f.disabled = false;
    paint(values);
    for (const f of fields) f.addEventListener('change', async () => {
      try { paint(await request({ [f.id]: f.checked })); status.textContent = 'Saved'; }
      catch (e) { status.textContent = e.message; try { paint(await request()); } catch {} }
    });
  } catch (e) { status.textContent = e.message; }
})();

const diagnostic = document.getElementById('diagnostics');
const welcome = new URLSearchParams(location.search).has('welcome');
if (welcome) {
  document.body.classList.add('welcome');
  document.querySelector('h1').textContent = 'ChatGPT Workflow installed';
}
async function checkHealth() {
  diagnostic.textContent = 'Checking extension health…';
  try {
    const r = await browser.runtime.sendMessage({ type: 'diagnostics' });
    if (!r?.ok) throw new Error(r?.error || 'Background did not respond');
    const first = `Background active · v${r.value.version}`;
    if (!r.value.sessionStorage) { diagnostic.textContent = first + ' · Session storage unavailable. Update Firefox or Zen.'; return; }
    if (welcome) { diagnostic.textContent = first + ' · Installation confirmed. Open or refresh ChatGPT, then check this extension’s popup on that tab.'; return; }
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url?.startsWith('https://chatgpt.com/')) { diagnostic.textContent = first + ' · Switch to a normal ChatGPT tab to check the page script and site access.'; return; }
    try {
      const d = await browser.tabs.sendMessage(tab.id, { type: 'cgw-content-health' });
      if (!d) throw new Error('No content response');
      if (d.stage !== 'running') diagnostic.textContent = first + ' · Page script: ' + d.stage + '. Refresh ChatGPT.';
      else diagnostic.textContent = first + ' · Page script active · ' + (!d.conversation ? 'No conversation open' : [d.messagesEnabled ? `${d.rows} identifiable messages` : 'Message resolution disabled', d.sectionsEnabled ? `${d.sections} identifiable sections` : 'Section completion disabled'].join(' · '));
    } catch (error) {
      diagnostic.textContent = first + ' · Page script not responding. Refresh ChatGPT and check extension site access.';
    }
  } catch (error) { diagnostic.textContent = 'Background unavailable: ' + error.message; }
}
document.getElementById('recheck').addEventListener('click', checkHealth);
checkHealth();
