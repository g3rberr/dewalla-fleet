'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {parseEnv} = require('node:util');
const {Writable} = require('node:stream');
const {createInterface} = require('node:readline/promises');
const preview = require('../fleet-preview.cjs');

const root = path.resolve(__dirname, '../..');
const providers = [
  ['GPS (baku.gps.az)', 'GPS_LOGIN', 'GPS_PASSWORD'],
  ['LUKOIL', 'LUKOIL_LOGIN', 'LUKOIL_PASSWORD'],
];

function readSettings(directory = root, env = process.env) {
  let saved = {};
  try {
    const filename = path.join(directory, '.env');
    if (!fs.lstatSync(filename).isFile()) throw Error('ENV');
    saved = parseEnv(fs.readFileSync(filename, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw Error('ENV');
  }
  // An unrelated setting (e.g. NODE_OPTIONS) from .env is never applied to
  // this process. Do not mix credentials from two sources for the same login.
  const fromFile = preview.credentials(saved);
  const fromShell = preview.credentials(env);
  for (const [, user, pass] of providers) {
    if (!fromShell[user] && !fromShell[pass]) continue;
    fromFile[user] = fromShell[user];
    fromFile[pass] = fromShell[pass];
  }
  return fromFile;
}

async function setup(config, ask) {
  const values = preview.credentials(config);
  for (const [label, user, pass] of providers) {
    let login = values[user].trim();
    let password = values[pass];
    if (ask && !login) login = (await ask(label + ' · логин (ввод скрыт) или Enter для пропуска: ', true)).trim();
    if (ask && login && !password) password = await ask(label + ' · пароль (скрыт) или Enter для пропуска: ', true);
    values[user] = login && password ? login : '';
    values[pass] = login && password ? password : '';
  }
  return values;
}

async function promptSettings(config, input = process.stdin, output = process.stdout, requireLive = false) {
  if (!input.isTTY || !output.isTTY || providers.every(([, u, p]) => config[u]?.trim() && config[p])) {
    return setup(config);
  }
  output.write(requireLive
    ? 'Для рабочего режима нужны GPS и LUKOIL. Без обоих входов сервер не запустится.\n'
    : 'Вход необязателен. Пустая строка пропускает подключение.\n');
  output.write('Введённые данные останутся в памяти до остановки сервера.\n\n');
  let hidden = false;
  const display = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) output.write(chunk);
      done();
    },
  });
  const rl = createInterface({input, output:display, terminal:true, historySize:0});
  const cancel = new AbortController();
  rl.on('SIGINT', () => cancel.abort());
  rl.on('close', () => cancel.abort());
  try {
    return await setup(config, async (question, secret) => {
      hidden = secret;
      if (secret) output.write(question);
      try {
        return await rl.question(secret ? '' : question, {signal:cancel.signal});
      } catch { throw Error('CANCEL'); }
      finally {
        if (secret) output.write('\n');
        hidden = false;
      }
    });
  } finally { rl.close(); }
}

function launchOptions(args) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--require-live' || args[i] === '--offline') {
      if (opts.requireLive || opts.offline) throw Error('MODE');
      opts[args[i] === '--require-live' ? 'requireLive' : 'offline'] = true;
    } else if (args[i] === '--port' && !Object.hasOwn(opts, 'port')) {
      const value = args[++i];
      if (!/^[0-9]{4,5}$/.test(value)) throw Error('PORT');
      opts.port = Number(value);
      if (opts.port < 1024 || opts.port > 65535) throw Error('PORT');
    } else throw Error('PORT');
  }
  return opts;
}

async function main() {
  const options = launchOptions(process.argv.slice(2));
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('NODE');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('TLS');
  console.log('Dewalla Fleet · Локальный запуск');
  const config = options.offline ? preview.credentials({}) :
    await promptSettings(readSettings(), process.stdin, process.stdout, options.requireLive);
  if (options.requireLive) {
    const missing = providers.filter(([,user,pass]) => !config[user]?.trim() || !config[pass]);
    if (missing.length) {
      // Only fixed provider labels are displayed, never input or exception details.
      console.error('Сервер не запущен: не указан вход в ' + missing.map(([label]) => label).join(' и ') + '.');
      process.exitCode = 1;
      return;
    }
    console.log('Данные для обоих входов указаны. Подключение и доступный период проверьте по свежим данным источников в панели.');
  } else if (options.offline) {
    console.log('Автономный режим: подключения GPS и LUKOIL отключены.');
  }
  for (const [label, user] of providers) {
    console.log(label + (config[user] ? ' · данные для входа указаны' : ' · подключение пропущено'));
  }
  preview.start(config, options.port ? {port:options.port} : {});
}

module.exports = {readSettings, setup, promptSettings, launchOptions};
if (require.main === module) main().catch(err => {
  if (err.message !== 'MODE') return preview.fail(err);
  console.error('Выберите один режим: --require-live или --offline.');
  process.exitCode = 1;
});
