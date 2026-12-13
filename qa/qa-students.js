// Student card (DB.fundraisers): new fields, ID rules, "he left → married?" flow,
// parent linking, import-update-by-ID, missing-data list.
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  await page.goto(process.env.QA_URL || 'http://localhost:8123/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const out = await page.evaluate(async () => {
    const T = [];
    const ok = (n, c, x) => T.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' | ' + x));
    const set = (id, v) => { const e = document.getElementById(id); if (e.type === 'checkbox') e.checked = !!v; else e.value = v; };
    currentUser = { id:'U1', email:'a@a.com', username:'a@a.com', displayName:'בודק', role:'superadmin', firstLogin:false };
    DB.users = [{ email:'a@a.com', username:'a@a.com', displayName:'בודק', role:'superadmin' }];
    DB.campaigns = [{ id:'C1', name:'מגבית', goal:1000, active:true }];
    DB.groups = []; DB.nextFRCode = 1; DB.nextCode = 1001; DB.settings = {}; DB.auditLog = [];
    DB.fundraisers = [
      { id:'FR1', code:'M0001', firstName:'יוסף', lastName:'כהן', vaad:'וועד א', idNumber:'', parentMobile:'0501111111' },
      { id:'FR2', code:'M0002', firstName:'דוד', lastName:'לוי', vaad:'ב', idNumber:'', studentMobile:'0502222222' },
      { id:'FR3', code:'M0003', firstName:'דוד', lastName:'לוי', vaad:'ג', idNumber:'', studentMobile:'0503333333' },
    ];
    DB.donors = [
      { id:'P1', code:'T1', firstName:'אבא', lastName:'כהן', affil:'הורה תלמיד', affils:['הורה תלמיד'], relations:[{ donorId:'fr_FR1', type:'בן' }], donations:[], futureDonations:[] },
      { id:'P2', code:'T2', firstName:'אבא', lastName:'לוי', affil:'הורה תלמיד', affils:['הורה תלמיד'], relations:[{ donorId:'fr_FR2', type:'בן' }, { donorId:'fr_FR3', type:'בן' }], donations:[], futureDonations:[] },
    ];
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('appWrapper').style.display = 'flex';

    // helpers & normalisation
    ok('shiur normalise', normShiur('וועד ב') === 'ב' && normShiur(' ג׳ ') === 'ג', normShiur('וועד ב'));
    ok('id zero-padded', normStudentId('12345', 'id') === '000012345' && normStudentId('AB123', 'passport') === 'AB123', normStudentId('12345','id'));
    ok('empty status is active', frIsActive({}) && !frIsActive({ status:'עזב' }), '');
    ok('age birthday boundary', frAgeOn('2008-06-15', new Date(2026, 5, 14)) === 17 && frAgeOn('2008-06-15', new Date(2026, 5, 15)) === 18, '');

    // new student with all fields
    openFRModal();
    set('fr_firstName', 'חדש'); set('fr_lastName', 'תלמיד'); set('fr_idNumber', '12345'); set('fr_vaad', 'ג');
    set('fr_birthDate', '2008-03-01'); set('fr_email', 'S@Mail.com'); set('fr_scholarship', true); set('fr_adultOverride', '');
    saveFR();
    let n = DB.fundraisers.find(f => f.firstName === 'חדש');
    ok('new student saved with new fields', !!n && n.idNumber === '000012345' && n.idKind === 'id' && n.status === 'פעיל' && n.birthDate === '2008-03-01' && n.email === 's@mail.com' && n.hasScholarship === true && n.vaad === 'ג', JSON.stringify(n));

    // duplicate ID blocked
    _lastActionAt.fr = 0; openFRModal();
    set('fr_firstName', 'כפול'); set('fr_lastName', 'כפול'); set('fr_idNumber', '000012345');
    saveFR();
    ok('duplicate ID blocked', !DB.fundraisers.some(f => f.firstName === 'כפול') && document.getElementById('frModal').classList.contains('open'), '');
    // passport accepted, text kept as typed
    set('fr_idKind', 'passport'); set('fr_idNumber', 'AB1234567'); _lastActionAt.fr = 0; saveFR();
    const pp = DB.fundraisers.find(f => f.firstName === 'כפול');
    ok('passport saved as typed', !!pp && pp.idKind === 'passport' && pp.idNumber === 'AB1234567', JSON.stringify(pp));
    // letters in a ת"ז blocked
    _lastActionAt.fr = 0; openFRModal(); set('fr_firstName', 'x'); set('fr_idNumber', '12AB'); saveFR();
    ok('letters in ת"ז blocked', !DB.fundraisers.some(f => f.firstName === 'x'), '');
    closeModal('frModal');

    // list: default filter hides non-active; shiur filter
    DB.fundraisers.find(f => f.id === 'FR3').status = 'בוגר';
    renderFRPage();
    ok('default list = active only', document.getElementById('frListBody').innerText.indexOf('M0003') < 0 && document.getElementById('frListBody').innerText.indexOf('M0001') >= 0, '');
    document.getElementById('frStatus').value = ''; renderFRList();
    ok('all-statuses shows alumni', document.getElementById('frListBody').innerText.indexOf('M0003') >= 0, '');
    DB.fundraisers.find(f => f.id === 'FR3').status = '';

    // parents tab
    openFRModal('FR1'); switchFRTab('parents');
    ok('parents tab lists linked donor', document.getElementById('frc-parents').innerText.includes('אבא כהן'), document.getElementById('frc-parents').innerText.slice(0, 200));
    set('frpSearch', 'לוי'); frParentSearch(); frLinkParent('P2');
    ok('link parent writes fr_ relation', DB.donors.find(d => d.id === 'P2').relations.some(r => r.donorId === 'fr_FR1'), '');
    closeModal('frModal');

    // === left + NOT married ===
    _lastActionAt.fr = 0; openFRModal('FR2'); set('fr_status', 'עזב'); saveFR();
    ok('left → prompt opens, nothing saved yet', document.getElementById('frLeftModal').classList.contains('open') && !DB.fundraisers.find(f => f.id === 'FR2').status, '');
    frLeftChoose(false);
    const f2 = DB.fundraisers.find(f => f.id === 'FR2');
    ok('left + not married: only status changes', f2.status === 'עזב' && !f2.linkedDonorId && DB.donors.length === 2, JSON.stringify(f2));
    ok('prompt closed, card closed', !document.getElementById('frLeftModal').classList.contains('open') && !document.getElementById('frModal').classList.contains('open'), '');

    // === left + married (FR1 has parent P1 with no other active sons; P2 linked too) ===
    _lastActionAt.fr = 0;
    openFRModal('FR1'); set('fr_status', 'עזב'); set('fr_email', 'yosef@x.com'); set('fr_studentMobile', '0509999999'); saveFR();
    frLeftChoose(true);
    ok('married form asks for year, default is a Hebrew year like תשפ״ז', document.getElementById('frLeftMarried').style.display !== 'none' && /^ת[א-ת]{1,3}״[א-ת]$/.test(document.getElementById('frl_year').value), document.getElementById('frl_year').value);
    ok('parents offered with default (P1 checked, P2 has no other active son but listed)', document.querySelectorAll('.frl-parent').length >= 1 && document.querySelector('.frl-parent[value="P1"]').checked, '');
    set('frl_year', ''); frLeftConfirm();
    ok('year is required', document.getElementById('frLeftModal').classList.contains('open') && !DB.fundraisers.find(f => f.id === 'FR1').status, '');
    set('frl_year', 'תשפ״ו'); set('frl_month', 'כסלו'); frLeftConfirm();
    const f1 = DB.fundraisers.find(f => f.id === 'FR1');
    const alum = DB.donors.find(d => d.id === f1.linkedDonorId);
    ok('student status saved + linked', f1.status === 'עזב' && !!alum, JSON.stringify(f1));
    ok('alumnus donor created', !!alum && alum.firstName === 'יוסף' && alum.affil === 'בוגר' && alum.affils.includes('בוגר') && alum.marriageYear === 'תשפ״ו' && alum.marriageMonth === 'כסלו' && alum.mobile === '0509999999' && alum.email === 'yosef@x.com' && /^T\d+/.test(alum.code), JSON.stringify(alum));
    ok('alumnus ↔ parent relations', alum.relations.some(r => r.donorId === 'P1' && r.type === 'הורה') && DB.donors.find(d => d.id === 'P1').relations.some(r => r.donorId === alum.id && r.type === 'בן'), JSON.stringify(alum.relations));
    ok('parent converted to הורה בוגר', DB.donors.find(d => d.id === 'P1').affil === 'הורה בוגר', DB.donors.find(d => d.id === 'P1').affil);
    ok('student record kept (history intact)', DB.fundraisers.some(f => f.id === 'FR1'), '');
    // parent with another ACTIVE son stays "הורה תלמיד" by default
    ok('P2 untouched (still has an active son)', DB.donors.find(d => d.id === 'P2').affil === 'הורה תלמיד', DB.donors.find(d => d.id === 'P2').affil);

    // re-saving a student who is already "עזב" does not ask again
    _lastActionAt.fr = 0; openFRModal('FR1'); set('fr_email', 'y2@x.com'); saveFR();
    ok('no second prompt', !document.getElementById('frLeftModal').classList.contains('open') && DB.fundraisers.find(f => f.id === 'FR1').email === 'y2@x.com', '');
    ok('history tab shows the event', (openFRModal('FR1'), switchFRTab('history'), document.getElementById('frc-history').innerText.includes('עזב')), '');
    closeModal('frModal');

    // === import: update by ת"ז / unambiguous name; ambiguous skipped; nothing blanked ===
    frImpRows = [
      { 'שם פרטי':'דוד', 'שם משפחה':'לוי', 'ת"ז':'11111111', 'שיעור':'וועד ב', 'תאריך לידה':'15/03/2008', 'מייל':'D@X.com', 'מלגה':'כן', 'סטטוס':'פעיל' },
      { 'שם פרטי':'דוד', 'שם משפחה':'לוי', 'ת"ז':'22222222', 'שיעור':'', 'תאריך לידה':'', 'מייל':'', 'מלגה':'', 'סטטוס':'' },
      { 'שם פרטי':'חדשה', 'שם משפחה':'לגמרי', 'ת"ז':'333333333', 'שיעור':'ה', 'תאריך לידה':'39000', 'מייל':'bad', 'מלגה':'', 'סטטוס':'' },
      { 'שם פרטי':'', 'שם משפחה':'', 'ת"ז':'000012345', 'שיעור':'ד', 'תאריך לידה':'', 'מייל':'', 'מלגה':'', 'סטטוס':'' },
    ];
    frImpHeaders = Object.keys(frImpRows[0]);
    const mapKey = { 'שם פרטי':'firstName', 'שם משפחה':'lastName', 'ת"ז':'idNumber', 'שיעור':'vaad', 'תאריך לידה':'birthDate', 'מייל':'email', 'מלגה':'hasScholarship', 'סטטוס':'status' };
    const mb = document.getElementById('frImpMapperBody'); mb.innerHTML = '';
    frImpHeaders.forEach(h => { const sel = document.createElement('select'); sel.dataset.col = h; const o = document.createElement('option'); o.value = FR_IMP_AUTO[_frImpNorm(h)]; o.selected = true; sel.appendChild(o); mb.appendChild(sel); });
    ok('auto-mapping recognises headers', frImpHeaders.every(h => FR_IMP_AUTO[_frImpNorm(h)] === mapKey[h]), frImpHeaders.map(h => h + '→' + FR_IMP_AUTO[_frImpNorm(h)]).join(','));
    const before = DB.fundraisers.length;
    frImpDoImport();
    const d2 = DB.fundraisers.find(f => f.id === 'FR2');
    ok('import: two same-name rows resolved by shiur', d2.idNumber === '011111111' && d2.vaad === 'ב' && d2.birthDate === '2008-03-15' && d2.email === 'd@x.com' && d2.hasScholarship === true, JSON.stringify(d2));
    ok('import: second same-name row takes the one remaining unidentified student', DB.fundraisers.find(f => f.id === 'FR3').idNumber === '022222222', JSON.stringify(DB.fundraisers.find(f => f.id === 'FR3')));
    const nw = DB.fundraisers.find(f => f.firstName === 'חדשה');
    ok('import: new student added w/ serial date, bad email dropped', !!nw && nw.idNumber === '333333333' && nw.birthDate.length === 10 && nw.email === '' && nw.status === 'פעיל', JSON.stringify(nw));
    ok('import: matched by ת"ז alone, existing data kept', DB.fundraisers.find(f => f.firstName === 'חדש').vaad === 'ד' && DB.fundraisers.find(f => f.firstName === 'חדש').email === 's@mail.com', '');
    ok('import: ID never duplicated', new Set(DB.fundraisers.filter(f => f.idNumber).map(f => f.idNumber)).size === DB.fundraisers.filter(f => f.idNumber).length, '');
    ok('import: undo snapshot recorded', !!(DB.auditLog[0] && DB.auditLog[0].undoData && DB.auditLog[0].undoData.snapshot.length === before), '');

    // === extra card fields: Hebrew birth date, HMO, previous school, address, father (derived) ===
    DB.donors.find(d => d.id === 'P1').address = 'הרב קוק 12, בית שמש'; DB.donors.find(d => d.id === 'P1').affils = ['הורה תלמיד']; DB.donors.find(d => d.id === 'P1').affil = 'הורה תלמיד';
    DB.donors.find(d => d.id === 'P1').geocodedNbh = 'רמת בית שמש';
    _lastActionAt.fr = 0; openFRModal('FR1');
    ok('father is derived from the linked "הורה תלמיד" donor', document.getElementById('fr_father').value === 'אבא כהן' && frFatherName(DB.fundraisers.find(f => f.id === 'FR1')) === 'אבא', document.getElementById('fr_father').value);
    set('fr_birthDate', '2008-03-01'); frBirthHint();
    ok('Hebrew birth date auto-filled (no ה׳ prefix)', /^[א-ת]{1,3}״?[א-ת]? [א-ת]+ ?[א-ת]* תשס״ח$/.test(document.getElementById('fr_birthHeb').value) || document.getElementById('fr_birthHeb').value.includes('תשס'), document.getElementById('fr_birthHeb').value);
    set('fr_birthHeb', 'כ״ד אדר א תשס״ח'); document.getElementById('fr_birthHeb').dispatchEvent(new Event('input')); set('fr_birthDate', '2008-03-02'); frBirthHint();
    ok('manually edited Hebrew date is not overwritten', document.getElementById('fr_birthHeb').value === 'כ״ד אדר א תשס״ח', document.getElementById('fr_birthHeb').value);
    set('fr_healthFund', 'מכבי'); set('fr_prevSchool', 'ת"ת עץ חיים');
    frFillAddressFromParent();
    ok('address copied from the parent card (parsed)', document.getElementById('fr_street').value === 'הרב קוק' && document.getElementById('fr_houseNumber').value === '12' && document.getElementById('fr_city').value === 'בית שמש' && document.getElementById('fr_neighborhood').value === 'רמת בית שמש', ['fr_street','fr_houseNumber','fr_city','fr_neighborhood'].map(i => document.getElementById(i).value).join('|'));
    saveFR();
    const x1 = DB.fundraisers.find(f => f.id === 'FR1');
    ok('new fields persisted', x1.healthFund === 'מכבי' && x1.prevSchool === 'ת"ת עץ חיים' && x1.street === 'הרב קוק' && x1.houseNumber === '12' && x1.city === 'בית שמש' && x1.neighborhood === 'רמת בית שמש' && x1.birthDateHeb === 'כ״ד אדר א תשס״ח', JSON.stringify(x1));
    ok('health funds come from editable settings', getSettings().healthFunds.includes('כללית') && SETTINGS_LISTS.some(l => l.key === 'healthFunds'), '');
    // no linked parent → empty
    _lastActionAt.fr = 0; openFRModal(DB.fundraisers.find(f => f.firstName === 'חדש').id);
    ok('no linked parent → father empty', document.getElementById('fr_father').value === '' && document.getElementById('fr_fatherOpen').style.display === 'none', document.getElementById('fr_father').value);
    closeModal('frModal');
    // import maps the new columns
    frImpRows = [{ 'ת"ז':'44444444', 'שם פרטי':'דוד', 'שם משפחה':'לוי', 'שיעור':'ג', 'קופת חולים':'לאומית', 'מקום לימודים קודם':'ישיבה קטנה', 'רחוב':'הנביאים', 'מספר בית':'7', 'יישוב':'ירושלים', 'שכונה':'גאולה', 'תאריך לידה':'2009-05-05' }];
    frImpHeaders = Object.keys(frImpRows[0]);
    const mb2 = document.getElementById('frImpMapperBody'); mb2.innerHTML = '';
    frImpHeaders.forEach(h => { const sel = document.createElement('select'); sel.dataset.col = h; const o = document.createElement('option'); o.value = FR_IMP_AUTO[_frImpNorm(h)] || ''; o.selected = true; sel.appendChild(o); mb2.appendChild(sel); });
    ok('import auto-maps the new headers', frImpHeaders.every(h => !!FR_IMP_AUTO[_frImpNorm(h)]), frImpHeaders.map(h => h + '→' + FR_IMP_AUTO[_frImpNorm(h)]).join(','));
    frImpDoImport();
    const imp = DB.fundraisers.find(f => f.idNumber === '044444444');
    ok('import fills address/HMO/school + Hebrew date from the Gregorian one', !!imp && imp.healthFund === 'לאומית' && imp.prevSchool === 'ישיבה קטנה' && imp.street === 'הנביאים' && imp.houseNumber === '7' && imp.city === 'ירושלים' && imp.neighborhood === 'גאולה' && imp.birthDateHeb.includes('תשס'), JSON.stringify(imp));

    // missing data
    openFRMissing('birthDate');
    ok('missing modal lists students without birth date', document.getElementById('frMissingBody').innerText.includes('M0003') || document.getElementById('frMissingBody').innerText.length > 0, '');
    closeModal('frMissingModal');
    ok('missing: override counts as resolved', !frMissing({ idNumber:'1', vaad:'א', email:'a@b.c', parentMobile:'1', isAdultOverride:true }).includes('birthDate') && frMissing({ idNumber:'1' }).includes('birthDate'), '');
    return T;
  });
  out.forEach(l => console.log(l));
  console.log(errors.length ? errors.join('\n') : '== no page errors ==');
  const fails = out.filter(l => l.startsWith('FAIL')).length + errors.length;
  console.log(fails ? `FAIL: ${fails}` : 'ALL STUDENT TESTS PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})();
