// Phone layout: no page, dialog or certificate tab may be wider than the screen (the user must never have to
// zoom out or pan sideways). Emulates a real phone (layout viewport = 390px) and reports every element that sticks out.
const { chromium, devices } = require('playwright');
const S = require('./fake-sb.js');
const { bigFixture } = require('./fixture.js');
const W = +(process.env.FIT_W || 390);

(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  S.seed(); S.rows.main.data = bigFixture(40);
  const ctx = await browser.newContext({ viewport: { width: W, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => { if (!/q\.(gte|lte|range) is not a function/.test(e.message)) errors.push('PAGEERROR: ' + e.message.split('\n')[0]); });   // the bare fake backend has no date-range queries
  page.on('dialog', d => d.accept());
  await page.exposeFunction('__srv', req => JSON.stringify(S.serve(JSON.parse(req))));
  await page.addInitScript(S.FAKE_CLIENT);
  await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof currentUser !== 'undefined' && currentUser && document.getElementById('appWrapper').style.display === 'flex', null, { timeout: 20000 });

  const bad = await page.evaluate(async (W) => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const out = [];
    const clipped = (el) => { for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) { const o = getComputedStyle(a); if (/(auto|scroll|hidden|clip)/.test(o.overflowX)) { const r = a.getBoundingClientRect(); if (r.left >= -2 && r.right <= innerWidth + 2) return true; } } return false; };
    const check = (where) => {
      const vw = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > vw + 1) out.push(`${where}: page scrolls sideways (scrollWidth ${document.documentElement.scrollWidth} > ${vw})`);
      // fields under 16px make iOS zoom the page on focus (and leave it zoomed)
      const small = [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]):not([type=color]), select, textarea')]
        .filter(el => el.getClientRects().length && !el.closest('.modal-overlay:not(.open)') && !el.closest('.page:not(.active)') && parseFloat(getComputedStyle(el).fontSize) < 16);
      if (small.length) out.push(`${where}: ${small.length} field(s) under 16px (iOS zooms on focus), e.g. ${small[0].outerHTML.slice(0, 80)}`);
      const seen = new Set();
      document.querySelectorAll('body *').forEach(el => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || cs.position === 'fixed' && !el.closest('.modal-overlay.open')) return;
        if (el.closest('#sidebar') && !document.getElementById('sidebar').classList.contains('mobile-open')) return;
        if (el.closest('.modal-overlay:not(.open)') || el.closest('.page:not(.active)') || el.closest('[style*="display:none"]')) return;
        if (el.tagName === 'OPTION' || el.closest('svg') || el.closest('#toastMsg')) return;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        if ((r.right > vw + 3 || r.left < -3) && !clipped(el)) {
          const k = el.tagName + '.' + String(el.className).slice(0, 30) + '#' + el.id;
          if (!seen.has(k)) { seen.add(k); out.push(`${where}: <${k}> left=${Math.round(r.left)} right=${Math.round(r.right)} w=${Math.round(r.width)}`); }
        }
      });
    };
    document.getElementById('appWrapper').scrollTo && 0;
    ok0 = innerWidth;
    for (const p of PAGE_IDS) { try { showPage(p); } catch (e) {} await wait(350); check('page ' + p); }
    // certificate tabs
    _ce.types = [{ id: 'T1', name: 'אישור לימודים לבנק', active: true, sort_order: 1, allowed_shiurim: [] }]; _ce.settings = {}; _ce.loaded = true; _ce.missingTables = false;
    showPage('certs'); await wait(300);
    for (const t of ['issue', 'dash', 'log', 'types', 'ivr', 'settings']) { try { switchCertTab(t); } catch (e) {} await wait(350); check('certs/' + t); }
    // issue screen with a chosen student + an open preview panel
    switchCertTab('issue'); await wait(200);
    _sb.functions = { invoke: async () => ({ data: { ok: true, text: 'שורה\n\nעוד שורה ארוכה '.repeat(8), templateText: 'x', pdfBase64: btoa('%PDF-1.4\n%%EOF'), missing: [] }, error: null }) };
    const f = (DB.fundraisers || [])[0]; if (f) { certPickStudent(f.id); await certIssuePreview(); await wait(300); check('certs/issue+preview'); }
    // dialogs
    const openers = { donorModal: () => openDonorModal((DB.donors || [])[0].id), quickDonModal: () => openQuickDonationModal(), reportsModal: () => openReportsModal(), labelsWizardModal: () => openLabelsWizard(), settingsModal: () => openSettingsModal(), duplicateModal: () => openDuplicateDetection(), yemotSettingsModal: () => openYemotSettings() };
    for (const id of [...document.querySelectorAll('.modal-overlay')].map(m => m.id).filter(Boolean)) {
      try { (openers[id] || (() => document.getElementById(id).classList.add('open')))(); } catch (e) { document.getElementById(id).classList.add('open'); }
      await wait(200); check('modal ' + id);
      document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
    }
    return out;
  }, W);
  bad.forEach(l => console.log('FAIL ' + l));
  errors.forEach(e => console.log(e));
  console.log(bad.length || errors.length ? `${bad.length + errors.length} problem(s) in qa-mobile-fit @${W}px` : `ALL PHONE-FIT CHECKS PASS @${W}px`);
  await browser.close();
  process.exit(bad.length || errors.length ? 1 : 0);
})();
