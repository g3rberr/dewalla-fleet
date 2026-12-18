import test from 'node:test';
import assert from 'node:assert/strict';
import { fuel, parseReport } from '../fuel.mjs';

const ru = 'Номер карты;АЗС;Товар;Номер транзакции;Дата и время;Количество;Сумма продажи';
const az = 'Kart nömrəsi;Yanacaqdoldurma məntəqəsi;Məhsul;Əməliyyat nömrəsi;Tarix və vaxt;Miqdar;Satış məbləği';
const en = 'Card number;Station;Product;Transaction ID;Date;Quantity;Sale amount';
const number = '0000000000001234';
const sample = number + ';АЗС-1;Diesel;87001;07-11-2026 09:15;27,2727;30';
const html = (headers, ...data) => '<table id="report"><thead><tr><th>' +
  headers.split(';').join('</th><th>') + '</th></tr></thead><tbody>' +
  data.map(row => '<tr><td>' + row.split(';').join('</td><td>') + '</td></tr>').join('') +
  '</tbody></table>';
const credentials = {login: 'unit-user', password: 'unit + password&'};
const json = (obj) => Response.json(obj);
const redirect = (target, status = 302) => new Response(null, {status, headers: {location: target}});
const registry = (url, n = number) => html('Номер карты;Статус;Держатель карты;PIN;Лимиты',
  n + ';Активна;22 AB 333;9912;<a href="' + url + '">подробнее</a>');
const detail = '../limits/index.php?cardId=17&cardNumber=' + number;
const report = html(ru, sample, 'Итого;;;;;27,2727;30');
const official = 'https://cabinet.lukoil.az/lk/lk_pages/';

// Stand-in for the HTML/JSON pages used by the original read-only client.
// Use only synthetic values and never make a real network call.
function fixture(patch = {}) {
  const calls = [];
  const handlers = {
    'index/index.php': () => new Response('<input name="password-input">', {
      headers: {'set-cookie': 'sid=before; Path=/; Secure; HttpOnly'},
    }),
    'index/model.php': () => new Response('', {
      status: 303, headers: {'set-cookie': 'sid=after; Path=/; Secure; HttpOnly', location: 'connected.php'},
    }),
    'index/connected.php': () => new Response('OK'),
    'index/main_page.php': () => new Response('<span>Balans:</span> <b>1&nbsp;234,56</b> AZN'),
    'fuel_cards/cards/model.php': () => json({returnCode: 'OK', html: registry(detail)}),
    'reports/cards_transactions/': () => new Response('ready'),
    'reports/cards_transactions/model.php': () => json({returnCode: 'OK', rows: report}),
    'fuel_cards/limits/index.php': () => new Response('ready'),
    'fuel_cards/limits/model.php': () => json({
      success: true,
      accountTypes: '<div data-account-type-id="42" class="selected account-type-block"><span>Diesel</span></div>',
      limitsData: [
        {accountTypeId: 42, value: '100', type: 'LITERS', period: 'dayLimit', chargesData: {day: 0}},
        {accountTypeId: 42, value: '100', type: 'LITERS', period: 'monthLimit', chargesData: {month: '27.2727'}},
        {accountTypeId: 42, value: '0', type: 'AMOUNT', period: 'weekLimit', chargesData: {}},
      ],
    }),
    ...patch,
  };
  return {
    calls,
    fetcher: async (url, init) => {
      const path = url.split('?')[0].replace(official, '');
      calls.push({path, url, init});
      if (!(path in handlers)) throw new Error('unexpected URL');
      return handlers[path]();
    },
  };
}

test('reads purchases then a fresh card snapshot, without exposing sensitive columns', async () => {
  const {calls, fetcher} = fixture();
  const data = await fuel(credentials, fetcher);
  assert.deepEqual(data.warnings, []);
  assert.equal(data.account_balance_azn, 1234.56);
  assert.equal(data.card_count, 1);
  const [card] = data.cards;
  assert.equal(card.suffix, '1234');
  assert.equal(card.status, 'Активна');
  assert.equal(card.card_id, '17');
  assert.equal(card.vehicle_plate, '22-AB-333');
  assert.equal(card.limits[0].fuel_type, 'Diesel');
  assert.equal(card.limits[0].spent, 0);
  assert.equal(card.limits[0].remaining, 100);
  assert.equal(card.limits[1].remaining, 72.7273);
  assert.equal(card.limits[2].spent, null);
  assert.equal(card.limits[2].limit_value, null);
  assert.equal(data.refuels.length, 1);
  const [refuel] = data.refuels;
  assert.equal(refuel.card_id, card.card_id);
  assert.equal(refuel.vehicle_plate, null); // current card assignment is not historical evidence
  assert.equal(refuel.card_number, '•••• 1234');
  assert.equal(refuel.amount_azn, 30);
  assert.equal(refuel.liters, 27.2727);
  assert.equal(refuel.occurred_at, '2026-11-07T05:15:00.000Z');
  for (const secret of [number, '9912', 'sid', credentials.login, credentials.password]) {
    assert.equal(JSON.stringify(data).includes(secret), false);
  }
  assert.ok(calls.every(c => c.url.startsWith(official) && c.init.redirect === 'manual'));
  for (const {path, init} of calls) {
    const cookie = path === 'index/index.php' ? undefined :
      path === 'index/model.php' ? 'sid=before' : 'sid=after';
    assert.equal(init.headers.cookie, cookie);
  }
  assert.equal(calls[2].init.method, 'GET');
  assert.equal(calls[2].init.body, undefined);
  const posts = calls.filter(c => c.init.method === 'POST');
  assert.deepEqual(posts.map(c => c.path), ['index/model.php', 'reports/cards_transactions/model.php', 'index/model.php']);
  assert.equal(posts[0].url, official + 'index/model.php?login');
  assert.equal(posts[2].url, posts[0].url);
  const auth = new URLSearchParams(posts[0].init.body);
  assert.equal(auth.get('password-input'), credentials.password);
  const query = new URLSearchParams(posts[1].init.body);
  assert.equal(Date.parse(query.get('dateEnd')) - Date.parse(query.get('dateStart')), 365 * 86400000);
  assert.equal(query.get('timeEnd'), '23:59');
  assert.deepEqual(data.purchase_window,{from:query.get('dateStart'),to:query.get('dateEnd')});
});

test('rejects login failure, unsafe redirects, sign-in challenges and raw transport errors', async () => {
  await assert.rejects(() => fuel({}, () => assert.fail()), /LUKOIL_CONFIG/);
  for (const [result, reason] of [
    [() => new Response('password-input'), 'AUTH'],
    [() => new Response('<input name="otp">'), 'AUTH'],
    [() => new Response('expired', {status: 401}), 'AUTH'],
    [() => new Response('unavailable', {status: 503}), 'NETWORK'],
    [() => redirect('https://other.invalid'), 'FORMAT'],
    [() => redirect('http://cabinet.lukoil.az/lk/lk_pages/'), 'FORMAT'],
    [() => redirect('https://cabinet.lukoil.az.secure.invalid'), 'FORMAT'],
    [() => redirect('./unexpected', 307), 'NETWORK'],
    [() => { throw new Error(credentials.password); }, 'NETWORK'],
  ]) {
    const {calls, fetcher} = fixture({'index/model.php': result});
    await assert.rejects(() => fuel(credentials, fetcher), {message: 'LUKOIL_' + reason});
    assert.equal(calls.length, 2);
  }
});

test('optional balance, registry and limit failures preserve the actual sales report', async () => {
  const {fetcher} = fixture({
    'index/main_page.php': () => new Response(''),
    'fuel_cards/cards/model.php': () => json({returnCode: 'ERROR'}),
  });
  const result = await fuel(credentials, fetcher);
  assert.equal(result.balance, null);
  assert.equal(result.refuels[0].amount_azn, 30);
  assert.deepEqual(result.warnings, ['LUKOIL_BALANCE', 'LUKOIL_REGISTRY']);
  const bad = fixture({'reports/cards_transactions/model.php': () => json({returnCode: 'ERROR'})});
  await assert.rejects(() => fuel(credentials, bad.fetcher), /LUKOIL_REPORT/);
});

test('invalid limit links and wrong card numbers never trigger detail requests', async () => {
  for (const href of ['//example.invalid/' + detail, '../delete/' + detail.split('?')[1],
    detail.replace(number, '0000000000000000'), detail + '&delete=1']) {
    const {calls, fetcher} = fixture({
      'fuel_cards/cards/model.php': () => json({returnCode: 'OK', html: registry(href)}),
    });
    const data = await fuel(credentials, fetcher);
    assert.deepEqual(data.warnings, ['LUKOIL_LIMITS']);
    assert.equal(calls.at(-1).path, 'fuel_cards/cards/model.php');
  }
});

test('HTML, report JSON, RU/AZ/EN, BOM, title rows, localized numbers and CSV quoting', () => {
  for (const text of [
    '\ufeffЗаголовок\n' + ru + '\n' + sample + '\nИтого;;;;;27,2727;30',
    html(az, sample),
    JSON.stringify({returnCode: 'OK', rows: html(az, sample)}),
    en.replaceAll(';', '\t') + '\n' + sample.replaceAll(';', '\t'),
    en.replaceAll(';', ',') + '\r\n' + sample.replace('27,2727', '"27,2727"').replaceAll(';', ','),
  ]) {
    const result = parseReport(text);
    assert.equal(result.refuels.length, 1);
    assert.equal(result.refuels[0].liters, 27.2727);
    assert.equal(result.refuels[0].occurred_at, '2026-11-07T05:15:00.000Z');
    assert.equal(result.refuels[0].vehicle_plate, null);
    assert.equal(result.cards[0].card_id, null);
    assert.equal(result.balance, null);
    assert.equal(JSON.stringify(result).includes(number), false);
  }
  const csv = ru + ';Госномер\n' + sample.replace('АЗС-1', '"АЗС; ""A"""') + ';10AA000';
  assert.equal(parseReport(csv).refuels[0].station, 'АЗС; "A"');
  assert.equal(parseReport(csv).refuels[0].vehicle_plate, '10-AA-000');
});

test('deduplicates transactions, excludes refunds and distinguishes a zero amount from missing data', () => {
  const sale = sample.replace(';30', ';0') + ';Продажа';
  const lines = [ru + ';Тип транзакции', sale, sale,
    sample.replace('87001', '87002') + ';Возврат',
    sample.replace('87001', '87003').replace('07-11', '31-11') + ';Продажа'];
  const data = parseReport(lines.join('\n'));
  assert.equal(data.refuels.length, 1);
  assert.equal(data.refuels[0].amount_azn, 0);
  assert.equal(data.skipped, 1);
  assert.deepEqual(data.warnings, ['LUKOIL_SKIPPED']);
  assert.throws(() => parseReport([ru, sample, sample.replace(';30', ';50')].join('\n')), /LUKOIL_FORMAT/);
  assert.throws(() => parseReport('arbitrary data'), /LUKOIL_FORMAT/);
  assert.throws(() => parseReport('x'.repeat(5*1024*1024+1)), /LUKOIL_SIZE/);
  assert.throws(() => parseReport(ru + '\n' + sample.replace('07-11', '31-11')), /LUKOIL_FORMAT/);
  assert.deepEqual(parseReport(html(ru)).refuels, []);
});

test('uses Baku wall time for Excel serial dates and honors explicit UTC offsets', () => {
  for (const [stamp, expected] of [['46023.5','2026-01-01T08:00:00.000Z'],
    ['2026-01-01T19:00:00+05:00','2026-01-01T14:00:00.000Z'],
    ['2026-01-01T19:00:00Z','2026-01-01T19:00:00.000Z']]) {
    const data = parseReport(ru + '\n' + sample.replace('07-11-2026 09:15', stamp));
    assert.equal(data.refuels[0].occurred_at, expected);
  }
});

test('a masked suffix is linked to a card only when unique in the registry', async () => {
  const change = {
    'reports/cards_transactions/model.php': () => json({returnCode: 'OK', rows: report.replace(number, '**** 1234')}),
  };
  const unique = await fuel(credentials, fixture(change).fetcher);
  assert.equal(unique.refuels[0].card_id, '17');
  assert.equal(unique.card_count, 1);
  const two = registry(detail).replace('</tbody>', '<tr><td>888888881234</td></tr></tbody>');
  const duplicate = await fuel(credentials, fixture({
    ...change, 'fuel_cards/cards/model.php': () => json({returnCode: 'OK', html: two}),
  }).fetcher);
  assert.equal(duplicate.refuels[0].card_id, null);
  assert.equal(duplicate.refuels[0].vehicle_plate, null);
  assert.ok(duplicate.warnings.includes('LUKOIL_AMBIGUOUS_CARD'));
});

test('a numeric card rounded to scientific notation is never associated with a plate', () => {
  const result = parseReport(ru + '\n' + sample.replace(number, '1.12001E+16'));
  assert.equal(result.refuels[0].card_suffix, null);
  assert.equal(result.cards.length, 0);
});

test('the model must return the actual report table, ignoring unrelated tables, totals, and page headers', async () => {
  const unrelated = html(ru, sample.replace('87001', '87002')).replace('id="report"', 'id="other"');
  const valid = report.replace('07-11-2026 09:15', '7-11-2026 9:15');
  const mixed = unrelated.repeat(13) + valid + unrelated;
  const model = 'reports/cards_transactions/model.php';
  const good = fixture({[model]: () => json({returnCode: 'OK', rows: mixed})});
  const result = await fuel({...credentials, local:true}, good.fetcher);
  assert.deepEqual(result.refuels.map(row => row.id), ['87001']);
  assert.equal(result.refuels[0].occurred_at, '2026-11-07T05:15:00.000Z');
  assert.equal(parseReport(mixed).refuels.length, 1);
  assert.equal(parseReport(unrelated).refuels.length, 1); // standalone export
  for (const bad of [unrelated, valid.slice(0, -8)]) {
    const invalid = fixture({[model]: () => json({returnCode: 'OK', rows: bad})});
    await assert.rejects(() => fuel(credentials, invalid.fetcher), /LUKOIL_FORMAT/);
    assert.equal(invalid.calls.filter(c => c.path === 'index/model.php').length, 1);
  }
});

test('one transient read failure recovers without repeating any sign-in request', async () => {
  let first = true;
  const {calls, fetcher} = fixture({
    'reports/cards_transactions/model.php': () => {
      if (!first) return json({returnCode: 'OK', rows: report});
      first = false;
      return new Response('temporarily unavailable', {status: 503});
    },
  });
  const result = await fuel({...credentials, local: true}, fetcher);
  assert.equal(result.refuels[0].amount_azn, 30);
  const posts = calls.filter(c => c.init.method === 'POST');
  assert.deepEqual(posts.map(c => c.path), ['index/model.php', 'reports/cards_transactions/model.php',
    'reports/cards_transactions/model.php', 'index/model.php']);
  assert.equal(posts[1].init.body, posts[2].init.body);
  assert.equal(posts[1].init.headers.cookie, posts[2].init.headers.cookie);
});

test('the public landing page gets at most one retry, both requests precede credentials', async () => {
  const {calls, fetcher} = fixture({'index/index.php': () => new Response(null, {status: 522})});
  await assert.rejects(() => fuel(credentials, fetcher), {message: 'LUKOIL_NETWORK',stage: 'step2_522'});
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.init.method === 'GET' && c.init.body === undefined));
});

test('Node fetch certificate errors surface a safe category with no retry or leaked cause', async () => {
  for (const code of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','CERT_HAS_EXPIRED']) {
    const {calls, fetcher} = fixture({'index/index.php': () => {
      throw new TypeError('fetch failed', {cause: {code, message: 'untrusted response text'}});
    }});
    await assert.rejects(() => fuel({...credentials, local: true}, fetcher), e => {
      assert.equal(e.message, 'LUKOIL_NETWORK');
      assert.equal(e.stage, 'step1_tls');
      assert.equal(e.cause, undefined);
      assert.equal(e.stack.includes('untrusted response text'), false);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('no retries for login POST, rate limits, credentials denied, captcha and one-time code', async () => {
  for (const [page, response, error] of [
    ['index/index.php', () => new Response('<input name="password-input"><div class="g-recaptcha"></div>'), 'AUTH'],
    ['index/index.php', () => new Response('<input autocomplete="one-time-code">'), 'AUTH'],
    ['index/index.php', () => new Response(null,{status: 429}), 'RATE'],
    ['index/model.php', () => json({returnCode: 'DENIED'}), 'AUTH'],
    ['index/model.php', () => json({success: false}), 'AUTH'],
    ['index/model.php', () => json({otpRequired: true}), 'AUTH'],
    ['index/model.php', () => new Response(null,{status: 522}), 'NETWORK'],
    ['index/model.php', () => { throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}}); }, 'NETWORK'],
    ['reports/cards_transactions/', () => new Response('<input id="captcha">'), 'AUTH'],
  ]) {
    const {calls,fetcher} = fixture({[page]:response});
    await assert.rejects(() => fuel({...credentials,local:true}, fetcher), {message: 'LUKOIL_' + error});
    assert.equal(calls.filter(c => c.path === page).length, 1);
    assert.equal(calls.filter(c => c.path === 'index/model.php').length, page === 'index/index.php' ? 0 : 1);
    assert.equal(calls.at(-1).path, page);
  }
});

test('the second login cannot discard a valid report or cause repeated authentication attempts', async () => {
  let logins = 0;
  const {calls,fetcher} = fixture({'index/model.php': () =>
    ++logins === 1 ? new Response('OK') : new Response('<input name="password-input">')});
  const result = await fuel(credentials, fetcher);
  assert.equal(result.account_balance_azn, null);
  assert.equal(result.refuels.length, 1);
  assert.deepEqual(result.warnings, ['LUKOIL_AUTH', 'LUKOIL_BALANCE', 'LUKOIL_REGISTRY']);
  assert.equal(logins, 2);
  assert.equal(calls.at(-1).path, 'index/model.php');
});

test('the limits model requires true success and numeric data, and preserves missing values', async () => {
  const path = 'fuel_cards/limits/model.php';
  for (const data of [
    {success:'false', limitsData:[]},
    {success:true, limitsData:[{value:'N/A'}]},
    {success:true, limitsData:[{value:30, chargesData:{month:'NaN'}}]},
  ]) {
    const result = await fuel(credentials, fixture({[path]: () => json(data)}).fetcher);
    assert.deepEqual(result.warnings,['LUKOIL_LIMITS']);
    assert.equal(result.cards[0].limits.length, 0);
    assert.equal(result.refuels.length, 1);
  }
  const meaningful = fixture({[path]: () => json({
    success:true,
    accountTypes:'<div class="account-type-block" data-account-type-id="2"><div></div></div><div>wrong label</div>',
    limitsData:[null, {accountTypeId:2, period:'weekLimit', value:'100', chargesData:{week:'', day:'0'}}],
  })});
  const result = await fuel(credentials, meaningful.fetcher);
  assert.equal(result.cards[0].limits[0].fuel_type,'Топливо');
  assert.equal(result.cards[0].limits[0].spent,null);
  assert.equal(result.cards[0].limits[0].usage_by_period.day,0);
});

test('local synchronization can read larger registries than the bounded Worker request', async () => {
  const rows = Array.from({length:18}, (_, i) => {
    const pan = String(12340000 + i);
    return pan + ';<a href="../limits/index.php?cardId=' + (i+1) + '&cardNumber=' + pan + '">info</a>';
  });
  const patch = {'fuel_cards/cards/model.php': () => json({returnCode:'OK',html:html('Номер карты;Лимит',...rows)})};
  const cloud = fixture(patch);
  const result = await fuel(credentials, cloud.fetcher);
  assert.ok(result.warnings.includes('LUKOIL_LIMITS'));
  assert.equal(cloud.calls.length,40);
  const local = fixture(patch);
  const complete = await fuel({...credentials,local:true}, local.fetcher);
  assert.deepEqual(complete.warnings, []);
  assert.equal(local.calls.filter(c => c.path === 'fuel_cards/limits/model.php').length,18);
});

test('diagnoses a refused connection before login and a gateway failure without exposing the upstream', async () => {
  for (const [response,stage] of [
    [() => { throw new TypeError('fetch failed', {cause:{code:'ECONNREFUSED', message:'private host'}}); },'step2_refused'],
    [() => new Response('private response', {status:503}),'step2_503']
  ]) {
    const {calls,fetcher}=fixture({'index/index.php':response});
    await assert.rejects(() => fuel({...credentials,local:true},fetcher),e=>{
      assert.equal(e.message,'LUKOIL_NETWORK');
      assert.equal(e.stage,stage);
      assert.equal(e.phase,'landing');
      assert.ok(!JSON.stringify(e).includes('private'));
      return true;
    });
    assert.equal(calls.length,2);
    assert.ok(calls.every(c => c.init.method==='GET' && !c.init.body));
  }
});

test('labels the exact failed phase and never retries a login or a human challenge', async () => {
  for (const [path,response,stage,phase] of [
    ['index/index.php',()=>new Response('<input autocomplete="one-time-code">'),'step1_challenge','landing'],
    ['index/model.php',()=>json({success:'false'}),'step2_auth','login'],
    ['index/model.php',()=>json({otpRequired:true}),'step2_challenge','login'],
    ['reports/cards_transactions/',()=>new Response('',{status:403}),'step4_403','report'],
    ['reports/cards_transactions/model.php',()=>json({returnCode:'ERR'}),'step5_report','purchases'],
    ['reports/cards_transactions/model.php',()=>new Response('',{status:429}),'step5_429','purchases'],
    ['reports/cards_transactions/model.php',()=>json({returnCode:'OK',rows:'<div>Unexpected format</div>'}),'step5_format','purchases']
  ]) {
    const {calls,fetcher}=fixture({[path]:response});
    await assert.rejects(()=>fuel(credentials,fetcher),{stage,phase});
    assert.equal(calls.filter(c=>c.path===path).length,1);
  }
});

test('a reassigned card does not rewrite a receipt or invent historical vehicle evidence', async()=>{
  const legacy = '10-AA-777';
  const noPlate = sample.replace('87001','87002')+';';
  const source = html(ru+';Госномер',sample+';'+legacy,noPlate);
  const result = await fuel(credentials, fixture({
    'reports/cards_transactions/model.php': () => json({returnCode:'OK',rows:source})
  }).fetcher);
  assert.equal(result.cards[0].vehicle_plate,'22-AB-333');
  assert.equal(result.refuels.find(t=>t.id==='87001').vehicle_plate,legacy);
  assert.equal(result.refuels.find(t=>t.id==='87002').vehicle_plate,null);
  assert.equal(result.refuels.reduce((s,t)=>s+t.amount_azn,0),60);
});

test('a response advertising additional purchase pages cannot become a complete annual total',async()=>{
  for(const paging of [{hasMore:true},{pagination:{page:1,totalPages:3}}]){
    const fx=fixture({'reports/cards_transactions/model.php':()=>json({returnCode:'OK',rows:report,...paging})});
    await assert.rejects(fuel(credentials,fx.fetcher), /LUKOIL_REPORT/);
    assert.equal(fx.calls.filter(c=>c.path==='index/model.php').length,1);
  }
});
