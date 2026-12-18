import {randomBytes,pbkdf2Sync} from 'node:crypto';
if(!process.stdout.isTTY)throw Error('Для создания паролей нужен интерактивный терминал');
const config=['admin','Автомобиль 1','Автомобиль 2'].map(label=>{
  const password=randomBytes(15).toString('base64url'),salt=randomBytes(16).toString('hex');
  console.log(label,'  ',password);
  return {salt,hash:pbkdf2Sync(password,salt,100000,32,'sha256').toString('hex')};
});
console.log('FLEET_ACCESS='+JSON.stringify(config));
