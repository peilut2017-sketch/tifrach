// Drag & drop of files onto every file field (import dialogs, certificate letterhead/signature uploads).
const { chromium } = require('playwright');
const S = require('./fake-sb.js');
const { bigFixture } = require('./fixture.js');

(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  const T = []; const ok = (n, c, x) => T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + JSON.stringify(x)));
  S.seed(); S.rows.main.data = bigFixture(20);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message.split('\n')[0]));
  await page.exposeFunction('__srv', req => JSON.stringify(S.serve(JSON.parse(req))));
  await page.addInitScript(S.FAKE_CLIENT);
  await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof currentUser !== 'undefined' && currentUser && document.getElementById('appWrapper').style.display === 'flex', null, { timeout: 20000 });

  const res = await page.evaluate(async () => {
    const R = [];
    const ok = (n, c, x) => R.push([n, !!c, x]);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const dt = (...files) => { const d = new DataTransfer(); files.forEach(f => d.items.add(f)); return d; };
    const fire = (type, el, d, xy) => { const r = el.getBoundingClientRect(); const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: d, clientX: xy ? xy[0] : r.left + 5, clientY: xy ? xy[1] : r.top + 5 }); el.dispatchEvent(ev); return ev; };
    const xlsx = new File(['a,b'], 'תורמים.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const txt = new File(['hi'], 'notes.txt', { type: 'text/plain' });
    const png = new File([new Uint8Array([137, 80, 78, 71])], 'sig.png', { type: 'image/png' });

    // 1. import dialog: dropped Excel file arrives as if chosen
    const got = [];
    window.impLoadFile = inp => got.push([...inp.files].map(f => f.name));
    window.processNedarimImport = inp => got.push(['ned', ...[...inp.files].map(f => f.name)]);
    openImportModal(); await wait(100);
    const modal = document.querySelector('.modal-overlay.open');
    const body = modal.querySelector('.modal-body') || modal;
    const lab = modal.querySelector('input[type=file]').closest('label');
    const ev1 = fire('dragover', body, dt(xlsx));
    ok('dragover on the dialog is accepted and highlights the upload area', ev1.defaultPrevented && lab.classList.contains('file-drop-active'), lab.className);
    const ev2 = fire('drop', body, dt(xlsx));
    ok('dropping an Excel file anywhere in the dialog feeds the file field', ev2.defaultPrevented && JSON.stringify(got) === JSON.stringify([['תורמים.xlsx']]), got);
    ok('highlight is removed after the drop', !lab.classList.contains('file-drop-active'), '');
    got.length = 0; window.toastWarn = m => { got.push('warn:' + m); };
    fire('drop', body, dt(txt));
    ok('a file type the field does not accept is refused with a message', got.length === 1 && /warn:.*נדרש/.test(got[0]), got);
    got.length = 0;
    const ev3 = fire('drop', document.getElementById('sidebar'), dt(xlsx));
    ok('while a dialog is open a drop outside it is ignored (and not opened by the browser)', ev3.defaultPrevented && !got.some(x => Array.isArray(x)), got);
    closeModal(modal.id);

    // 2. a drop on a page without any file field is swallowed
    got.length = 0; showPage('dash'); await wait(100);
    const ev4 = fire('drop', document.getElementById('mainContent'), dt(xlsx));
    ok('a stray file drop does not navigate away from the app', ev4.defaultPrevented && /warn:/.test(got[0] || ''), [ev4.defaultPrevented, got.slice()]);
    const ev5 = fire('drop', document.getElementById('mainContent'), (() => { const d = new DataTransfer(); d.setData('text/plain', 'x'); return d; })());
    ok('non-file drags (text, row re-ordering) are left alone', !ev5.defaultPrevented, '');

    // 3. certificate settings: three upload fields, the nearest one wins
    window.certUpload = (k, inp) => got.push(['cert', k, [...inp.files].map(f => f.name)]);
    _ce.settings = {}; _ce.types = []; _ce.loaded = true; _ce.missingTables = false;
    showPage('certs'); await wait(200); switchCertTab('settings'); await wait(100);
    const sigWrap = document.getElementById('cs_file_signature').closest('.fg');
    const r = sigWrap.getBoundingClientRect();
    got.length = 0;
    fire('drop', sigWrap, dt(png), [r.left + r.width / 2, r.top + r.height / 2]);
    ok('certificate uploads: the signature field gets the dropped PNG', JSON.stringify(got) === JSON.stringify([['cert', 'signature', ['sig.png']]]), got);
    got.length = 0;
    const lw = document.getElementById('cs_file_letterhead').closest('.fg').getBoundingClientRect();
    fire('drop', document.getElementById('cs_file_letterhead').closest('.fg'), dt(png), [lw.left + 10, lw.top + 10]);
    ok('and the letterhead field gets its own', got[0] && got[0][1] === 'letterhead', got);
    got.length = 0; fire('drop', sigWrap, dt(xlsx), [r.left + 5, r.top + 5]);
    ok('a spreadsheet is not accepted as a signature image', !got.some(x => Array.isArray(x)), got);
    return R;
  });
  let bad = 0;
  res.forEach(([n, c, x]) => { T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + JSON.stringify(x))); });
  T.filter(l => l.startsWith('FAIL')).forEach(l => { bad++; console.log(l); });
  errors.forEach(e => { bad++; console.log(e); });
  console.log(bad ? `${bad} problem(s) in qa-dnd` : `ALL ${T.length} DRAG&DROP TESTS PASS`);
  await browser.close();
  process.exit(bad ? 1 : 0);
})();
