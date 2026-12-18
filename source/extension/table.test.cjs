const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Compile the actual normalizer and the extension's classic script together.
// Deliberately omit Chrome APIs, network APIs and a global document.
const prefix = fs.readFileSync(path.join(__dirname,'../server/fuel.mjs'),'utf8')
  .split('function portalURL')[0].replace(/^import .*$/gm,'').replace(/^export /gm,'');
const reader = fs.readFileSync(path.join(__dirname,'read-table.js'),'utf8');
const sandbox = vm.createContext({}, {codeGeneration: {strings:false,wasm:false}});
const {read,parse} = vm.runInContext(prefix + '\n' + reader +
  '\n({read:readVisibleLukoilReport, parse:parseReport})', sandbox, {timeout:1000});
const plain = value => JSON.parse(JSON.stringify(value));
const origin = 'https://cabinet.lukoil.az';
const route = '/lk/lk_pages/reports/cards_transactions';
const ru = ['Номер карты','АЗС','Товар','Номер транзакции','Дата и время','Количество','Сумма продажи'];
const az = ['Kart nömrəsi','Yanacaqdoldurma məntəqəsi','Məhsul','Əməliyyat nömrəsi','Tarix və vaxt','Miqdar','Satış məbləği'];
const en = ['Card number','Station','Product','Transaction ID','Date','Quantity','Sale amount'];
const sale = ['0000000000001234','АЗС-1','Diesel','87001','07-11-2026 09:15','27,2727','30'];

function dom(t) {
  const unexpected = [], selectors = [];
  t.after(() => {
    assert.deepEqual(unexpected,[]);
    assert.ok(selectors.every(s => s === 'table#report'));
  });
  const blocked = key => () => { unexpected.push(key); throw Error('private page data'); };
  const guard = (obj, ...keys) => {
    for (const key of keys) Object.defineProperty(obj,key,{get:blocked(key)});
    return obj;
  };
  function element(tagName, children = [], options = {}) {
    const node = {
      nodeType:1, tagName, rowSpan:1, colSpan:1, ...options,
      closest(selector) {
        if (selector !== '[hidden],[inert],[aria-hidden="true" i]') return blocked(selector)();
        return this.hidden || this.ariaHidden || this.inert ? this : null;
      },
      checkVisibility(opts) {
        return !this.cssHidden && !(this.transparent && opts.opacityProperty) &&
          !(this.invisible && opts.visibilityProperty) && !(this.skipped && opts.contentVisibilityAuto);
      },
      getBoundingClientRect() { return {width:20,height:this.collapsed ? 0 : 25}; },
    };
    if (options.private) guard(node, 'childNodes');
    else node.childNodes = children.map(v => typeof v === 'string' ? {nodeType:3,data:v} : v);
    return guard(node,'innerText','textContent','innerHTML','outerHTML','value','href','src','dataset');
  }
  const cell = (value,options={}) => element('TD',Array.isArray(value)?value:[value],options);
  const row = (values,options={}) => {
    const {section='TBODY',heading=false,...attrs} = options;
    const r = element('TR',[],{parentElement:{tagName:section},...attrs});
    if (attrs.private) return guard(r,'cells');
    r.cells = values.map(v => typeof v === 'string' ? element(heading?'TH':'TD',[v]) : v);
    return r;
  };
  const header = (labels=ru) => row(labels,{heading:true,section:'THEAD'});
  function page(rows, options={}) {
    const table = options.missing ? null : element('TABLE',[],{rows,...options.table});
    const location = guard({origin,pathname:route+'/',...options.location},'href','search','hash');
    return guard({location,querySelector(selector) {selectors.push(selector); return table;}},
      'cookie','forms','body','documentElement','activeElement','querySelectorAll','defaultView');
  }
  return {element,cell,row,header,page,selectors};
}

test('official report path variants give the same RU/AZ/EN masked results as file import', t => {
  const {header,row,page} = dom(t);
  for (const [labels,tail] of [[ru,''],[az,'/'],[en,'/index.php']]) {
    const doc = page([header(labels),row(sale)],{location:{pathname:route+tail}});
    const report = plain(read(doc));
    const imported = plain(parse(labels.join(';')+'\n'+sale.join(';')));
    assert.ok(Number.isFinite(Date.parse(report.synced_at)));
    assert.deepEqual({...report,synced_at:null},{...imported,synced_at:null});
    assert.equal(report.refuels[0].occurred_at,'2026-11-07T05:15:00.000Z');
    assert.equal(report.refuels[0].card_number,'•••• 1234');
    assert.equal(report.refuels[0].amount_azn,30);
    assert.equal(report.refuels[0].liters,27.2727);
    assert.equal(report.cards[0].suffix,'1234');
    assert.equal(report.account_balance_azn,null);
    assert.doesNotMatch(JSON.stringify(report),/0000000000001234/);
  }
});

test('rejects other origins and non-report pages before any DOM query', t => {
  const {page,selectors} = dom(t);
  for (const location of [
    {origin:'http://cabinet.lukoil.az'},{origin:origin+'.invalid'},{origin:'https://example.invalid'},
    {pathname:'/lk/lk_pages/index/index.php'},{pathname:route+'/model.php'},
    {pathname:route+'/index.php/other'},{pathname:route+'/../other'},{pathname:route+'-other'},
  ]) assert.throws(()=>read(page([],{location})),{message:'NO_REPORT'});
  assert.equal(selectors.length,0);
});

test('no attempt to read a missing, hidden, collapsed, or editable table or row', t => {
  const {page,row,header} = dom(t);
  assert.throws(()=>read(page([],{missing:true})),{message:'NO_REPORT'});
  const variants = ['hidden','ariaHidden','inert','cssHidden','transparent','invisible','skipped','collapsed','isContentEditable'];
  for (const attr of variants) {
    const invisible = {[attr]:true,private:true};
    assert.throws(()=>read(page([],{table:invisible})),{message:'NO_REPORT'});
    assert.throws(()=>read(page([header(),row(sale,invisible)])),{message:'EMPTY'});
  }
});

test('reads text and BR only in permitted columns, without controls, attributes, hidden spans, PIN or holder names', t => {
  const {element,cell,row,header,page} = dom(t);
  const tags = ['INPUT','TEXTAREA','SELECT','FORM','BUTTON','SCRIPT','STYLE','SVG','IFRAME','TABLE'];
  const controls = tags.map(tag=>element(tag,[],{private:true}));
  const station = cell([
    element('A',['АЗС-1']),...controls,
    element('SPAN',[],{private:true,transparent:true}),
    element('DIV',[],{private:true,hidden:true}),
    element('B',[],{private:true,isContentEditable:true}),
  ]);
  const date = cell(['07-11-2026',element('BR'),'09:15']);
  const titles = ['PIN','Пароль','Адрес','Держатель карты',...ru,'Госномер','Тип транзакции'];
  const forbidden = cell([],{private:true});
  const data = [forbidden,forbidden,forbidden,'private-holder',sale[0],station,sale[2],sale[3],
    date,sale[5],sale[6],'10 AB 222','Продажа'];
  const report = read(page([header(titles),row(data),row(data),row([],{section:'TFOOT',private:true})]));
  assert.equal(report.refuels.length,1);
  assert.equal(report.refuels[0].station,'АЗС-1');
  assert.equal(report.refuels[0].vehicle_plate,'10-AB-222');
  assert.equal(report.cards[0].vehicle_plate,'10-AB-222');
  assert.doesNotMatch(JSON.stringify(report),/private|0000000000001234|PIN|Пароль/);
});

test('hidden cells and malformed layouts do not shift unrelated values into visible columns', t => {
  const {cell,row,header,page} = dom(t);
  const hidden = cell([],{private:true,hidden:true});
  const blocked = cell([],{private:true});
  const report = read(page([
    header(['PIN',...ru,'Госномер']),
    row([blocked,...sale,hidden]),
    row([blocked,...sale.slice(0,6),hidden,'10-AB-111']),
    row([blocked,...sale.slice(0,6),cell([],{private:true,colSpan:2}),blocked]),
    row([blocked,...sale]),
  ]));
  assert.equal(report.refuels.length,1);
  assert.equal(report.refuels[0].vehicle_plate,null);
  assert.throws(()=>read(page([header([...ru.slice(0,6),hidden]),row(sale.map(()=>blocked))])),
    {message:'LUKOIL_FORMAT'});
  assert.throws(()=>read(page([row(sale.map(()=>blocked))])),{message:'LUKOIL_FORMAT'});
});

test('only totals, refunds, blank rows or an empty table yield EMPTY', t => {
  const {page,row,header} = dom(t);
  for (const rows of [[],[header()],[header(),row(['Итого','','','','','','30'])],
    [header(),row(Array(7).fill(''))],[header([...ru,'Тип транзакции']),row([...sale,'Возврат'])]]) {
    assert.throws(()=>read(page(rows)),{message:'EMPTY'});
  }
});

test('explicit TH headings without THEAD and TD headings inside THEAD are supported', t => {
  const {page,row} = dom(t);
  for (const heading of [row(ru,{heading:true}), row(ru,{section:'THEAD'}),row(ru)]) {
    assert.equal(read(page([heading,row(sale)])).refuels[0].id,'87001');
  }
});

test('invalid headings, malformed values and DOM exceptions never leak arbitrary error text', t => {
  const {page,row,header} = dom(t);
  for (const rows of [[header([...ru,'Карта']),row([...sale,sale[0]])],
    [header(),row([...sale.slice(0,6),'not an amount'])],[header([...ru.slice(0,6),'Сумма скидки'])]]) {
    assert.throws(()=>read(page(rows)),{message:'LUKOIL_FORMAT'});
  }
  const doc = page([]);
  doc.querySelector = ()=>{throw Error('private page detail');};
  assert.throws(()=>read(doc),{message:'LUKOIL_FORMAT'});
});

test('bounded row, cell, text and nesting limits', t => {
  const {page,row,header,cell,element} = dom(t);
  let deep = 'Аз';
  for(let i=0;i<20;i++) deep = element('SPAN',[deep]);
  for (const rows of [new Array(20001),[header(Array(101).fill('x'))],
    [header(),row([sale[0],'x'.repeat(4097),...sale.slice(2)])],
    [header(),row([sale[0],cell(deep),...sale.slice(2)])]]) {
    assert.throws(()=>read(page(rows)),{message:'LUKOIL_SIZE'});
  }
});
