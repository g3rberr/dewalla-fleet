// This service worker keeps only a short-lived refresh job in Chrome session
// storage. LUKOIL credentials and downloaded operation rows never enter it.
const FLEET_ORIGINS = new Set([
  'https://dewalla-fleet-view-61894.nanazon137.chatgpt.site',
  'http://127.0.0.1:3000',
]);
const LEDGER = /^https:\/\/cabinet\.lukoil\.az\/lk\/lk_pages\/reports\/cards_transactions(?:\/(?:index\.php)?)?(?:[?#].*)?$/;
const FLEET_PATHS = new Set(['/', '/index.html', '/full', '/full.html']);
const WORKER_KEY = 'lukoilVisibleReportWorker';
const WORKER_ALARM = 'lukoilVisibleReportRefresh';
const WORKER_TIMEOUT = 'lukoilVisibleReportTimeout';
const WORKER_ERRORS = new Set(['NO_REPORT', 'EMPTY', 'LUKOIL_FORMAT', 'LUKOIL_SIZE', 'PAGES', 'REFRESH']);

function isFleetTab(tab) {
  try {
    const url = new URL(tab.url);
    return FLEET_ORIGINS.has(url.origin) && FLEET_PATHS.has(url.pathname);
  } catch { return false; }
}

function isLukoilSender(sender) {
  return sender.id === chrome.runtime.id && !!sender.tab && LEDGER.test(sender.url || '');
}

async function fleetTabs(incognito) {
  return (await chrome.tabs.query({})).filter(tab => isFleetTab(tab) && tab.incognito === incognito);
}

async function targetFor(sender, id) {
  const tabs = await fleetTabs(sender.tab.incognito);
  const selected = tabs.find(tab => tab.id === id);
  if (!selected) return {error: tabs.length ? 'TARGET' : 'NO_TARGET'};
  return {tab: selected};
}

async function transfer(message, sender) {
  if (!isLukoilSender(sender) || !message?.report?.refuels?.length || message.type !== 'transfer-report')
    return {error: 'SOURCE'};
  const target = await targetFor(sender, message.targetTabId);
  if (target.error) return {error: target.error};
  const receipt = await chrome.tabs.sendMessage(target.tab.id,
    {type: 'receive-report', report: message.report}, {frameId: 0});
  return receipt?.ok ? {ok: true, tabId: target.tab.id} : {error: 'REFRESH'};
}

function cleanFilters(value) {
  if (!value || typeof value !== 'object') return null;
  const fields = ['cardId', 'posTrxType', 'siteId', 'dateStart', 'timeStart', 'dateEnd', 'timeEnd'];
  const result = {};
  for (const field of fields) {
    const entry = value[field];
    if (typeof entry !== 'string' || entry.length > 48 || /[<>\u0000-\u001f]/.test(entry)) return null;
    result[field] = entry;
  }
  const date = /^\d{4}-\d{2}-\d{2}$/;
  const time = /^\d{2}:\d{2}$/;
  if (!date.test(result.dateStart) || !date.test(result.dateEnd) ||
      result.dateStart > result.dateEnd ||
      result.timeStart && !time.test(result.timeStart) || result.timeEnd && !time.test(result.timeEnd)) return null;
  const days = (Date.parse(result.dateEnd + 'T00:00:00Z') - Date.parse(result.dateStart + 'T00:00:00Z')) / 86400000;
  return Number.isFinite(days) && days >= 0 && days <= 366 ? result : null;
}

async function getWorker() {
  return (await chrome.storage.session.get(WORKER_KEY))[WORKER_KEY] || null;
}

async function stopWorker(reason = null) {
  await chrome.alarms.clear(WORKER_ALARM);
  await chrome.alarms.clear(WORKER_TIMEOUT);
  await chrome.storage.session.remove(WORKER_KEY);
  return {ok: true, reason};
}

async function startWorker(message, sender) {
  if (!isLukoilSender(sender)) return {error: 'SOURCE'};
  const filters = cleanFilters(message.filters);
  const target = await targetFor(sender, message.targetTabId);
  if (target.error) return {error: target.error};
  if (!filters) return {error: 'FILTERS'};
  const worker = {
    enabled: true,
    tabId: sender.tab.id,
    targetTabId: target.tab.id,
    incognito: sender.tab.incognito === true,
    filters,
    intervalMinutes: 10,
    nextRunAt: Date.now() + 10 * 60_000,
  };
  await chrome.storage.session.set({[WORKER_KEY]: worker});
  await chrome.alarms.create(WORKER_ALARM, {delayInMinutes: worker.intervalMinutes});
  return {ok: true, worker};
}

async function handleMessage(message, sender) {
  if (!isLukoilSender(sender)) return {error: 'SOURCE'};
  if (message.type === 'get-targets') {
    const tabs = await fleetTabs(sender.tab.incognito);
    return {targets: tabs.map(tab => {
      const url = new URL(tab.url);
      return {id: tab.id, title: String(tab.title || 'Dewalla Fleet').slice(0, 100),
        view: url.searchParams.get('view') || '', origin: url.origin};
    })};
  }
  if (message.type === 'worker-state') {
    const worker = await getWorker();
    return worker?.enabled && worker.tabId === sender.tab.id ? {worker} : {worker: null};
  }
  if (message.type === 'worker-start') return startWorker(message, sender);
  if (message.type === 'worker-stop') {
    const worker = await getWorker();
    if (worker?.tabId !== sender.tab.id) return {ok: true};
    return stopWorker();
  }
  if (message.type === 'worker-result') {
    const worker = await getWorker();
    if (!worker?.enabled || worker.tabId !== sender.tab.id) return {ok: false};
    const status = message.status === 'ok' ? 'ok' :
      WORKER_ERRORS.has(message.error) ? message.error : 'REFRESH';
    if (status !== 'ok') return stopWorker(status);
    worker.lastCompletedAt = Date.now();
    worker.nextRunAt = Date.now() + worker.intervalMinutes * 60_000;
    worker.pending = false;
    await chrome.storage.session.set({[WORKER_KEY]: worker});
    await chrome.alarms.clear(WORKER_TIMEOUT);
    await chrome.alarms.create(WORKER_ALARM, {delayInMinutes: worker.intervalMinutes});
    return {ok: true, nextRunAt: worker.nextRunAt};
  }
  if (message.type === 'transfer-report') return transfer(message, sender);
  return {error: 'UNKNOWN'};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  handleMessage(message, sender).then(reply, () => reply({error: 'REFRESH'}));
  return true;
});

chrome.alarms.onAlarm.addListener(async alarm => {
  const worker = await getWorker();
  if (!worker?.enabled) return;
  if (alarm.name === WORKER_TIMEOUT) {
    if (worker.pending) await stopWorker('REFRESH');
    return;
  }
  if (alarm.name !== WORKER_ALARM) return;
  try {
    const [source, target] = await Promise.all([
      chrome.tabs.get(worker.tabId), chrome.tabs.get(worker.targetTabId),
    ]);
    if (!LEDGER.test(source.url || '') || source.incognito !== worker.incognito || !isFleetTab(target) ||
        target.incognito !== worker.incognito) return stopWorker('TARGET');
    worker.pending = true;
    worker.nextRunAt = null;
    await chrome.storage.session.set({[WORKER_KEY]: worker});
    await chrome.tabs.reload(source.id);
    // A report page that never finishes its UI request must not trigger a
    // rapid sequence of reloads. The content script will reschedule on success.
    await chrome.alarms.create(WORKER_TIMEOUT, {delayInMinutes: 5});
  } catch { await stopWorker('TARGET'); }
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const worker = await getWorker();
  if (worker?.tabId === tabId || worker?.targetTabId === tabId) await stopWorker('TARGET');
});

chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (!change.url) return;
  const worker = await getWorker();
  if (worker?.tabId === tabId && !LEDGER.test(change.url)) await stopWorker('NO_REPORT');
});
