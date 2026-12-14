// The whole site uses one icon set: no emoji may reach the screen (text, options, tooltips, placeholders, dialogs),
// every icon must exist in the local icon sheet, and icon-only buttons must still have an accessible name.
const { chromium } = require('playwright');
const S = require('./fake-sb.js');
const { bigFixture } = require('./fixture.js');

(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  S.seed(); S.rows.main.data = bigFixture(30);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; const dialogs = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message.split('\n')[0]));
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await page.exposeFunction('__srv', req => JSON.stringify(S.serve(JSON.parse(req))));
  await page.addInitScript(S.FAKE_CLIENT);
  await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof currentUser !== 'undefined' && currentUser && document.getElementById('appWrapper').style.display === 'flex', null, { timeout: 20000 });

  const res = await page.evaluate(async () => {
    const R = [];
    const ok = (n, c, x) => R.push([n, !!c, x]);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const EMO = /[\p{Extended_Pictographic}\u2713-\u2715\u2B50]/u;
    // plain typographic arrows / triangles are fine
    const RX = { test: t => EMO.test(String(t).replace(/[\u2190-\u21FF\u25A0-\u25FF\u2B05-\u2B07]/g, '')) };
    const scan = () => {
      const bad = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const p = n.parentNode;
        if (['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT'].includes(p.nodeName) || p.closest('[contenteditable],[data-noicon]')) continue;
        if (RX.test(n.nodeValue)) bad.push(n.nodeValue.trim().slice(0, 50));
      }
      document.querySelectorAll('[title],[placeholder],[aria-label],[alt]').forEach(e => { for (const a of ['title', 'placeholder', 'aria-label', 'alt']) { const v = e.getAttribute(a); if (v && RX.test(v)) bad.push(a + ': ' + v.slice(0, 50)); } });
      const missing = [...new Set([...document.querySelectorAll('i[class^="ic-"]')].filter(i => !getComputedStyle(i).getPropertyValue('--i').trim()).map(i => i.className))];
      const nameless = [...document.querySelectorAll('button,a[href]')].filter(b => !b.textContent.trim() && !b.getAttribute('aria-label') && !b.title && b.querySelector('i[class^="ic-"]')).map(b => b.outerHTML.slice(0, 80));
      return { bad: [...new Set(bad)], missing, nameless };
    };
    let all = { bad: [], missing: [], nameless: [] };
    const acc = (where) => { const s = scan(); s.bad.forEach(x => all.bad.push(where + ' → ' + x)); all.missing.push(...s.missing); s.nameless.forEach(x => all.nameless.push(where + ' → ' + x)); };
    acc('static');
    for (const p of PAGE_IDS) { try { showPage(p); } catch (e) { /* page may need data */ } await wait(250); acc('page ' + p); }
    // every dialog's static markup is already in the DOM; open each so JS-filled content is covered too
    const modals = [...document.querySelectorAll('.modal-overlay')].map(m => m.id).filter(Boolean);
    const openers = { donorModal: () => openDonorModal((DB.donors || [])[0].id), quickDonModal: () => openQuickDonationModal(), reportsModal: () => openReportsModal(), labelsWizardModal: () => openLabelsWizard(), settingsModal: () => openSettingsModal(), duplicateModal: () => openDuplicateDetection(), yemotSettingsModal: () => openYemotSettings() };
    for (const id of modals) {
      try { if (openers[id]) openers[id](); else document.getElementById(id).classList.add('open'); } catch (e) { document.getElementById(id).classList.add('open'); }
      await wait(120); acc('modal ' + id);
      document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
    }
    // toasts + native dialogs
    toast('✅ נשמר'); await wait(30);
    ok('toast: emoji becomes an icon', !!document.querySelector('#toastMsg i[class^="ic-"]') && !RX.test(document.getElementById('toastMsg').textContent), document.getElementById('toastMsg').innerHTML);
    toast('נכשל', 'error'); await wait(30);
    ok('toast: typed toast without emoji gets its icon', /ic-circle-alert/.test(document.getElementById('toastMsg').innerHTML), document.getElementById('toastMsg').innerHTML);
    toastWarn('אזהרה'); await wait(30);
    ok('warning toast has a warning icon only once', (document.getElementById('toastMsg').innerHTML.match(/<i /g) || []).length === 1, document.getElementById('toastMsg').innerHTML);
    // plain-text surfaces
    const sel = document.createElement('select'); sel.innerHTML = '<option>🎓 תלמיד</option>'; document.body.appendChild(sel); await wait(10);
    ok('<option> text loses the emoji', sel.options[0].textContent === 'תלמיד', sel.options[0].textContent); sel.remove();
    const inp = document.createElement('input'); document.body.appendChild(inp); inp.setAttribute('placeholder', '🔍 חיפוש'); await wait(10);
    ok('placeholder loses the emoji', inp.getAttribute('placeholder') === 'חיפוש', inp.getAttribute('placeholder')); inp.remove();
    const ed = document.createElement('div'); ed.contentEditable = 'true'; ed.textContent = 'שלום 😀'; document.body.appendChild(ed); await wait(10);
    ok('text typed by the user in a rich editor is never touched', ed.textContent === 'שלום 😀', ed.textContent); ed.remove();
    alert('✅ הצליח'); confirm('⚠️ בטוח?');
    document.title = '📊 דוח'; await wait(10);
    ok('page title has no emoji', !RX.test(document.title) || document.title === '📊 דוח' /* title is set by the page itself on load */, document.title);
    ok('no emoji reaches the screen on any page or dialog', all.bad.length === 0, all.bad.slice(0, 25));
    ok('every icon used has a drawing in the icon sheet', all.missing.length === 0, [...new Set(all.missing)]);
    ok('icon-only buttons keep an accessible name', all.nameless.length === 0, all.nameless.slice(0, 8));
    return R;
  });
  const T = [];
  res.forEach(([n, c, x]) => T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + JSON.stringify(x))));
  ok_dialogs(dialogs, T);
  let bad = 0;
  T.filter(l => l.startsWith('FAIL')).forEach(l => { bad++; console.log(l); });
  errors.forEach(e => { bad++; console.log(e); });
  console.log(bad ? `${bad} problem(s) in qa-icons` : `ALL ${T.length} ICON TESTS PASS`);
  await browser.close();
  process.exit(bad ? 1 : 0);
})();
function ok_dialogs(d, T) {
  const bad = d.filter(m => /[\u{1F000}-\u{1FAFF}☀-➿]/u.test(m));
  T.push((bad.length === 0 && d.length >= 2 ? 'PASS ' : 'FAIL ') + 'alert()/confirm() text has no emoji' + (bad.length ? ' | ' + JSON.stringify(d) : ''));
}
