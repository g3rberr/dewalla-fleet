import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fuel } from '../server/fuel.mjs';
import { systemFetch } from '../server/curl-fetch.mjs';
import { createHandler, diagnostic, HOST, PORT, ORIGIN } from './handler.mjs';

async function input() {
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({input: process.stdin, output, terminal: true, historySize: 0});
  rl.on('SIGINT', () => {
    rl.close();
    process.stdout.write('\n');
    process.exit(0);
  });
  try {
    const login = (await rl.question('Логин LUKOIL: ')).trim();
    process.stdout.write('Пароль LUKOIL (ввод скрыт): ');
    hidden = true;
    const password = await rl.question('');
    process.stdout.write('\n');
    if (!login || !password) throw Error('EMPTY');
    return {login, password};
  } finally { rl.close(); }
}

async function readReport(options) {
  console.log('Получен запрос панели. Загружаю отчёт LUKOIL…');
  try {
    const data = await fuel(options, systemFetch);
    if (data.warnings.includes('LUKOIL_AUTH')) {
      console.warn('Операции получены, но для обновления лимитов требуется новый вход. Перезапустите помощник.');
    } else console.log('Отчёт получен. Следующее обновление возможно через 10 минут.');
    return data;
  } catch (e) {
    const {stage,phase} = diagnostic(e);
    const step = {landing:'Открытие кабинета',login:'Вход',report:'Открытие отчёта',
      purchases:'Загрузка покупок',balance:'Баланс',registry:'Карты',limits:'Лимиты'}[phase];
    if (stage) console.warn((step || 'Проверка соединения') + ' · ' + stage);
    if (stage?.endsWith('_challenge')) {
      console.warn('Кабинет требует подтверждение входа. Войдите в него в браузере и импортируйте выгрузку.');
    } else if (e.message === 'LUKOIL_AUTH') {
      console.warn('Кабинет не подтвердил доступ. Проверьте его в браузере и перезапустите помощник.');
    } else if (e.message === 'LUKOIL_NETWORK' && phase === 'landing') {
      console.warn('Сбой до отправки логина и пароля. Проверьте, открывается ли кабинет LUKOIL с этого компьютера.');
    } else console.warn('Не удалось получить отчёт. Подробности смотрите в панели.');
    throw e;
  }
}

async function start() {
  if (Number(process.versions.node.split('.')[0]) < 22) {
    throw Error('NODE');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('TTY');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('TLS');
  console.log('Dewalla Fleet · LUKOIL\nДанные входа хранятся в памяти до закрытия программы.');
  const handle = createHandler(await input(), readReport);
  const server = createServer({requestTimeout: 15_000, headersTimeout: 10_000}, (req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) return res.destroy();
      res.writeHead(500, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end('{"error":"LUKOIL_NETWORK"}');
    });
  });
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE'
      ? 'Порт 38764 занят. Закройте уже запущенный помощник и повторите запуск.'
      : 'Не удалось запустить локальное подключение.');
    process.exitCode = 1;
  });
  server.listen(PORT, HOST, () => {
    console.log('\nОткройте ' + ORIGIN + ' на этом компьютере.');
    console.log('В панели нажмите «Подключить ПК» и разрешите доступ к локальной сети.');
    console.log('Оставьте это окно открытым. Чтобы отключиться, нажмите Ctrl+C.');
  });
}

start().catch(e => {
  const hints = {
    NODE: 'Нужен Node.js версии 22 или новее.',
    TTY: 'Запустите помощник в интерактивном терминале.',
    TLS: 'Проверка TLS отключена в системе. Включите её и перезапустите помощник.',
    EMPTY: 'Логин и пароль не могут быть пустыми.',
  };
  console.error(hints[e.message] || 'Не удалось запустить помощник.');
  process.exitCode = 1;
});
