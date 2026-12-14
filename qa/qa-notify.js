// Incoming chat messages: chime (muteable) + in-app push; and the merge toast must stay quiet for chat traffic.
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  await page.addInitScript(() => {
    window.__osc = 0;
    window.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() {} createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      createOscillator() { window.__osc++; return { frequency: {}, connect() {}, start() {}, stop() {} }; } };
  });
  await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const out = await page.evaluate(async () => {
    const T = [];
    const ok = (n, c, x) => T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + x));
    const wait = ms => new Promise(r => setTimeout(r, ms));
    localStorage.removeItem('chatSoundMuted_v1');
    currentUser = { id:'U1', email:'me@x.com', username:'me@x.com', displayName:'אני', role:'superadmin', firstLogin:false };
    DB.users = [{ email:'me@x.com', username:'me@x.com', displayName:'אני', role:'superadmin' }, { email:'bob@x.com', username:'bob@x.com', displayName:'בוב כהן', role:'editor' }];
    DB.donors = []; DB.groups = []; DB.campaigns = []; DB.fundraisers = []; DB.messages = []; DB.chats = [];
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('appWrapper').style.display = 'flex';
    window._currentPage = 'dash';
    initMessaging(); _chatSeedSeen();
    const dm = _dmId('me@x.com', 'bob@x.com');
    const chat = { id: dm, type: 'dm', members: ['me@x.com', 'bob@x.com'], createdAt: new Date().toISOString() };
    const msg = (id, text) => ({ id, chatId: dm, from: 'bob@x.com', text, ts: new Date().toISOString(), readBy: {} });
    document.dispatchEvent(new Event('pointerdown'));   // unlock audio, as a real click would

    // 1. broadcast → chime + push card
    window.__osc = 0;
    _chatOnRemoteMsg({ m: msg('M1', 'שלום, אפשר לדבר?'), chat });
    const cards = () => [...document.querySelectorAll('#chatPushHost .chat-push')];
    ok('push card appears with sender + text', cards().length === 1 && cards()[0].innerText.includes('בוב כהן') && cards()[0].innerText.includes('שלום, אפשר לדבר?'), cards().map(c => c.innerText).join('|'));
    ok('chime played (two tones)', window.__osc === 2, window.__osc);
    // 2. same message again through the DB sync → no duplicate alert
    _chatAfterSync();
    ok('no duplicate card / chime from the sync path', cards().length === 1 && window.__osc === 2, cards().length + '/' + window.__osc);
    // 3. muted: card yes, sound no
    document.getElementById('chatPushHost').innerHTML = '';
    toggleChatMute();
    ok('mute persisted + icon', localStorage.getItem('chatSoundMuted_v1') === '1', '');
    window.__osc = 0;
    _chatOnRemoteMsg({ m: msg('M2', 'הודעה שנייה'), chat });
    ok('muted → still a visual push, no sound', cards().length === 1 && window.__osc === 0, cards().length + '/' + window.__osc);
    toggleChatMute();   // unmute (plays confirmation chime)
    ok('unmute persisted', localStorage.getItem('chatSoundMuted_v1') === '0', '');
    // 4. click on the card opens that chat on the messages page
    cards()[0].click(); await wait(250);
    ok('click opens the conversation', window._currentPage === 'messages' && _chatOpenId === dm && cards().length === 0, window._currentPage + '/' + _chatOpenId);
    // 5. viewing that chat with the tab visible → no alert
    window.__osc = 0;
    _chatOnRemoteMsg({ m: msg('M3', 'אתה רואה אותי'), chat });
    ok('open conversation → no push, no chime', cards().length === 0 && window.__osc === 0, cards().length + '/' + window.__osc);
    closeChat(); showPage('dash'); window._currentPage = 'dash';
    // 6. the old toast must not fire for chat-only changes, but must for real data changes
    const clone = o => JSON.parse(JSON.stringify(o));
    _baseDB = clone(DB);
    const remote = clone(DB); remote.messages.push(msg('M4', 'דרך הסנכרון'));
    document.getElementById('toastMsg') && (document.getElementById('toastMsg').textContent = '');
    const res = _applyRemoteMerge({ data: remote, updated_at: new Date().toISOString() });
    ok('chat-only sync: no "changes merged" toast', !(document.getElementById('toastMsg')?.textContent || '').includes('שולבו') && res.remoteApplied === 0 && res.quiet >= 1, JSON.stringify({ t: document.getElementById('toastMsg')?.textContent, res: { a: res.remoteApplied, q: res.quiet } }));
    ok('…but the message is alerted via the sync path', cards().length === 1 && cards()[0].innerText.includes('דרך הסנכרון'), cards().length);
    document.getElementById('chatPushHost').innerHTML = '';
    _baseDB = clone(DB);
    const remote2 = clone(DB); remote2.donors.push({ id: 'Dx', code: 'T9', firstName: 'חדש', lastName: 'תורם', donations: [], futureDonations: [], relations: [] });
    _applyRemoteMerge({ data: remote2, updated_at: new Date().toISOString() });
    ok('real data change still toasts', (document.getElementById('toastMsg')?.textContent || '').includes('שולבו'), document.getElementById('toastMsg')?.textContent);
    // 7. own messages / read messages never alert
    window.__osc = 0;
    DB.messages.push({ id: 'M5', chatId: dm, from: 'me@x.com', text: 'שלי', ts: new Date().toISOString(), readBy: {} });
    DB.messages.push({ id: 'M6', chatId: dm, from: 'bob@x.com', text: 'כבר נקראה', ts: new Date().toISOString(), readBy: { 'me@x.com': 'x' } });
    _chatNotifyNew();
    ok('own / already-read messages are silent', cards().length === 0 && window.__osc === 0, cards().length);
    // 8. button state
    renderChatPage(); const b = document.getElementById('waMuteBtn');
    ok('mute button present and shows bell', !!b && !!b.querySelector('.ic-bell'), b && b.innerHTML);
    return T;
  });
  out.forEach(l => console.log(l));
  console.log(errors.length ? errors.join('\n') : '== no page errors ==');
  const fails = out.filter(l => l.startsWith('FAIL')).length + errors.length;
  console.log(fails ? `FAIL: ${fails}` : 'ALL NOTIFY TESTS PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
