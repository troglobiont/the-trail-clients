import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [sessionPath, reportPath] = process.argv.slice(2);
const stage=JSON.parse(await readFile(sessionPath,'utf8'));
const playwright=process.env.TRAIL_PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(resolve(process.env.TRAIL_PLAYWRIGHT_MODULE)))
  : await import('playwright');
const {chromium}=playwright.default??playwright;
const browser=await chromium.launch({executablePath:process.env.TRAIL_CHROME_BINARY,headless:true});
const options={viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1,
  ...(stage.preview&&{httpCredentials:stage.preview})};
const snapshots=[];
const mail=async email=>{
  for(let attempt=0;attempt<40;attempt++){
    const response=await fetch(stage.mailbox+'/code?email='+encodeURIComponent(email),
      {headers:{Authorization:'Bearer '+stage.controlKey}});
    if(response.ok)return (await response.json()).code;
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error('OTP did not arrive in the test mailbox');
};
async function login(page,account){
  await page.getByRole('heading',{name:'Войти или зарегистрироваться'}).waitFor();
  await page.getByLabel('Электронная почта').fill(account.email);
  const delivery=page.waitForResponse(response=>response.url().endsWith('/api/auth/code'),{timeout:8000});
  await page.getByRole('button',{name:'Получить код'}).click();
  const sent=await delivery;
  assert.equal(sent.status(),202,await sent.text());
  await page.getByRole('heading',{name:'Код из письма'}).waitFor();
  await page.getByLabel('Шестизначный код').fill(await mail(account.email));
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.getByRole('link',{name:'Сегодня',exact:true}).waitFor();
}
async function screen(page,name){
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(reportPath){await page.screenshot({path:join(reportPath,name+'.png'),fullPage:true});snapshots.push(name);}
}
try {
  if (reportPath) await mkdir(reportPath,{recursive:true});
  if (stage.preview) {
    const noGate=await fetch(stage.origin,{redirect:'manual'});
    assert.equal(noGate.status,401);
  }
  const context=await browser.newContext(options),page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(stage.origin);
  await page.getByRole('heading',{name:'Войти или зарегистрироваться'}).waitFor();
  await screen(page,'01-sign-in');
  await login(page,stage.first);
  await screen(page,'02-today');
  await page.getByRole('link',{name:'Календарь',exact:true}).click();
  await page.getByRole('link',{name:new RegExp(stage.first.title)}).click();
  await page.getByRole('heading',{name:stage.first.title,exact:true}).waitFor();
  assert.equal(await page.locator('.training-exercise-guide').count(),5);
  await page.getByRole('button',{name:/Румынская тяга/}).click();
  const modal=page.getByRole('dialog');
  await modal.getByRole('button',{name:'EN'}).click();
  await modal.getByRole('heading',{name:/Kickstand Romanian/}).waitFor();
  await modal.locator('img').evaluate(img=>img.decode());
  await screen(page,'03-guide');
  await modal.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByLabel('Комментарий тренеру').fill('Проверка формы на телефоне');
  await page.getByRole('button',{name:'Сохранить отметку'}).click();
  await page.getByText('Отметка отправлена',{exact:true}).waitFor();
  await page.getByRole('link',{name:'Оплаты',exact:true}).click();
  await page.getByText('Месяц оплачен',{exact:false}).waitFor();
  await page.getByText('История оплат',{exact:true}).click();
  await screen(page,'04-payments');
  const cacheEntries=await page.evaluate(async()=>{
    await navigator.serviceWorker.ready;
    return (await Promise.all((await caches.keys()).map(async key=>(await (await caches.open(key)).keys()).map(entry=>new URL(entry.url).pathname)))).flat();
  });
  assert.ok(cacheEntries.some(path=>path.endsWith('.js')));
  assert.ok(cacheEntries.every(path=>/^\/(portal\.[a-f\d]+\.(js|css)|icon-(192|512)\.png)$/.test(path)));
  await page.goto(stage.origin+'/#training/'+stage.second.workout);
  await page.getByRole('heading',{name:'Тренировка недоступна'}).waitFor();
  await page.getByRole('link',{name:'Профиль',exact:true}).click();
  await page.getByRole('button',{name:'Выйти из аккаунта'}).click();
  await page.getByRole('heading',{name:'Войти или зарегистрироваться'}).waitFor();
  await login(page,stage.second);
  assert.equal(await page.getByText(stage.first.title,{exact:true}).count(),0);
  await page.getByRole('link',{name:'Календарь',exact:true}).click();
  await page.getByRole('link',{name:new RegExp(stage.second.title)}).waitFor();
  await page.getByRole('link',{name:'Профиль',exact:true}).click();
  await page.getByRole('button',{name:'Выйти из аккаунта'}).click();
  await page.getByRole('heading',{name:'Войти или зарегистрироваться'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({width:390,realSupabaseJWT:true,privateGuides:5,accountSwitch:true,privateBrowserCache:false,snapshots}));
  await context.close();
} finally {await browser.close();}
