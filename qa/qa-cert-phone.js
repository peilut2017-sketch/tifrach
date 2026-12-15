// Phone: the certificate preview must show the whole page fitted to the screen (not a cut-off built-in PDF viewer).
// pdf.js is requested from the CDN by the page; here the CDN URLs are answered from the local npm copy.
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const fs = require('fs'), path = require('path');
const STUB = `
window.__cert = { calls: [], fn: {}, tables: {} };
window.supabase = { createClient: () => { const S = window.__cert;
  class Q { constructor(t){ this.t=t; } select(){return this;} order(){return this;} limit(){return this;} eq(){return this;} maybeSingle(){this.sg=1;return this;} single(){this.sg=1;return this;}
    then(res, rej){ const t = S.tables[this.t]; const r = { data: this.sg ? ((t||[])[0] || null) : (t || []), error: null }; return Promise.resolve(r).then(res, rej); } }
  return { auth: { getSession: async () => ({ data: { session: { user: { id:'U1', email:'a@a.com' } } } }), getUser: async () => ({ data: { user: { id:'U1', email:'a@a.com' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe(){} } } }), signOut: async () => ({}), signInWithPassword: async () => ({ data: { user: { id:'U1', email:'a@a.com' } } }) },
    from: t => new Q(t), channel: () => ({ on(){ return this; }, subscribe(){ return this; }, send: async()=>({}), unsubscribe: async()=>({}) }), removeChannel: async()=>({}),
    functions: { invoke: async (name, o) => { S.calls.push({ name, body: o.body }); const f = S.fn[o.body.action]; return { data: typeof f === 'function' ? f(o.body) : f, error: null }; } },
    storage: { from: () => ({ upload: async () => ({ data: {}, error: null }) }) }, rpc: async () => ({ data: null, error: null }) }; } };`;
(async () => {
  const pdf = await PDFDocument.create(); const pg = pdf.addPage([595.28, 841.89]); const f = await pdf.embedFont(StandardFonts.Helvetica);
  pg.drawText('Certificate test page', { x: 60, y: 760, size: 24, font: f });
  pg.drawRectangle({ x: 20, y: 20, width: 555, height: 800, borderWidth: 3, borderColor: rgb(0, 0, 0), color: rgb(1, 1, 1) });          // a frame at the page edge: any cropping is visible
  const b64 = Buffer.from(await pdf.save()).toString('base64');
  const lib = path.join(__dirname, 'node_modules/pdfjs-dist/build');
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  const T = []; const ok = (n, c, x) => T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + JSON.stringify(x)));
  const errors = [];
  async function run(label, blockCdn) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e.message));
    await page.route('**/pdfjs-dist@3.11.174/build/pdf.min.js', r => blockCdn ? r.abort() : r.fulfill({ path: path.join(lib, 'pdf.min.js'), contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await page.route('**/pdfjs-dist@3.11.174/build/pdf.worker.min.js', r => r.fulfill({ path: path.join(lib, 'pdf.worker.min.js'), contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await page.addInitScript(STUB);
    await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    const r = await page.evaluate(async (b64) => {
      const wait = ms => new Promise(x => setTimeout(x, ms)); const S = window.__cert;
      currentUser = { id: 'U1', email: 'a@a.com', username: 'a@a.com', displayName: 'x', role: 'superadmin', firstLogin: false };
      DB.users = [{ email: 'a@a.com', username: 'a@a.com', role: 'superadmin' }]; DB.settings = {}; DB.groups = [];
      DB.fundraisers = [{ id: 'FR1', code: 'M1', firstName: 'יוסף', lastName: 'כהן', vaad: 'ג', idNumber: '012345678', email: 'y@x.com' }];
      document.getElementById('loginScreen').style.display = 'none'; document.getElementById('appWrapper').style.display = 'flex';
      S.tables = { certificate_types: [{ id: 'T1', code: 'bank', name: 'אישור לבנק', active: true, sort_order: 1, allowed_shiurim: [], template_html: 'x' }], cert_settings: [{ id: true }], certificate_requests: [] };
      S.fn.preview = () => ({ ok: true, text: 'x', templateText: 'x', missing: [], pdfBase64: b64 });
      showPage('certs'); await wait(400);
      certPickStudent('FR1'); await certIssuePreview(); await wait(2500);
      const pages = document.getElementById('ce_pages'), f = document.getElementById('ce_pdf');
      const cvs = [...pages.querySelectorAll('canvas')];
      const r0 = cvs[0] && cvs[0].getBoundingClientRect(), pr = pages.getBoundingClientRect();
      return { canvases: cvs.length, pagesShown: pages.style.display !== 'none', iframeHidden: f.style.display === 'none', cw: r0 && Math.round(r0.width), ch: r0 && Math.round(r0.height), pw: Math.round(pr.width),
        left: r0 && Math.round(r0.left), right: r0 && Math.round(r0.right), vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth,
        // the page frame is drawn 20pt from every edge: the rightmost drawn pixel column must be inside the canvas
        ink: cvs[0] ? (() => { const c = cvs[0], d = c.getContext('2d').getImageData(0, Math.floor(c.height / 2), c.width, 1).data; let first = -1, last = -1; for (let i = 0; i < c.width; i++) { if (d[i * 4] < 128) { if (first < 0) first = i; last = i; } } return { first, last, w: c.width }; })() : null,
        warned: !!document.querySelector('.toast, #toast, [role=status]') };
    }, b64);
    await page.waitForTimeout(900); await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', `cert-phone-${label}.png`) });
    await ctx.close(); return r;
  }
  const a = await run('pdfjs', false);
  ok('phone: pages are drawn as canvases, built-in viewer hidden', a.canvases === 1 && a.pagesShown && a.iframeHidden, a);
  ok('phone: the page fits the screen width (no sideways scroll)', a.cw > 0 && a.cw <= a.pw && a.right <= a.vw && a.sw <= a.vw, a);
  ok('phone: A4 proportions kept, nothing cropped', Math.abs(a.ch / a.cw - 1.414) < 0.02 && a.ink && a.ink.first > 5 && a.ink.last < a.ink.w - 5, a);
  const b = await run('fallback', true);
  ok('phone: without pdf.js the built-in viewer is the fallback', b.canvases === 0 && !b.iframeHidden, b);
  T.forEach(t => console.log(t)); if (errors.length) console.log('PAGEERROR ' + errors.slice(0, 3).join(' | '));
  const bad = T.some(t => t.startsWith('FAIL')) || errors.length;
  console.log(bad ? 'PHONE PREVIEW FAILURES' : 'ALL PHONE PREVIEW TESTS PASS'); await browser.close(); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
