// node test/visual-review.cjs [--packaged] [--size=1360x850] [--out=...]
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const root = path.resolve(__dirname, process.argv.includes('--packaged')?'../win-x64/resources/app':'..');
const output = path.resolve(option('out') || path.join(os.tmpdir(), 'rusich-visual-review'));
const requested = option('size');
const sizes = requested ? [requested] : ['1360x850', '1200x800', '900x700', '680x580'];

function option(name) {
  const prefix = '--' + name + '=';
  return process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
}

// Keep Chromium's temporary profile and cache separate from the installed application.
async function runHidden() {
  const {spawnSync} = require('node:child_process');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'rusich-ui-'));
  try {
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const args = ['--user-data-dir=' + profile, __filename, ...process.argv.slice(2)];
    const result = spawnSync(require('electron'), args, {env, stdio: 'inherit', windowsHide: true, timeout: 90000});
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    await fs.rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  }
}

function fixtures() {
  const project = 'C:\\Проекты\\Выставка';
  const checkedAt = new Date(2026, 11, 12, 14, 25).getTime();
  const state = {
    version: require('../package.json').version, installed: true, auto: true,
    project, recent: [project, 'C:\\Проекты\\Архив музея', 'C:\\Проекты\\Путеводитель'],
    cli: 'C:\\Tools\\Claude\\claude.exe', engineReady: true, wizard: false,
    environment: {step: 'ready', note: 'WSL 2 и Ubuntu готовы к работе.', version: '2.1.0'},
    endpoint: 'AmneziaVPN', route: {
      ip: '203.0.113.24', country: 'Нидерланды', locale: 'nl-NL', timeZone: 'Europe/Amsterdam', checkedAt
    },
    browser: {width: 1440, height: 900, font: 'Arial'}, connectors: []
  };
  const account = {
    loggedIn: true, email: 'alex@example.test', plan: 'Pro', checkedAt,
    five: {remaining: 78, reset: checkedAt + 3 * 3600000},
    week: {remaining: 64, reset: checkedAt + 4 * 86400000},
    models: [{value: 'sonnet', name: 'Sonnet'}, {value: 'opus', name: 'Opus'}, {value: 'haiku', name: 'Haiku'}]
  };
  const titles = ['Афиша выставки', 'Программа открытия', 'Текст приглашения', 'Подписи к экспонатам', 'План экскурсии'];
  const history = titles.map((title, index) => ({id: 'demo-' + index, title, messages: []}));
  Object.assign(history[0], {
    settings: {model: 'sonnet', effort: 'medium', mode: 'default'},
    isolated: true, session: '00000000-0000-4000-8000-000000000001',
    messages: [
      {role: 'Вы', text: 'Собери афишу выставки «Форма и свет». Возьми даты из программы и покажи макет.'},
      {role: 'Действие', status: 'Завершено', text: 'Чтение файла · Программа.md'},
      {role: 'Действие', status: 'Завершено', text: 'Работа с Claude Design', artifact: {
        kind: 'design', title: 'Афиша выставки', path: 'Афиша.dc.html', url: 'https://claude.ai/design/preview'
      }},
      {role: 'Claude', text: '**Афиша готова.** Даты и место вынесены на первый план.\n\n- 14–28 марта, с 12:00 до 20:00\n- Галерея № 3, первый этаж\n\nОткройте предпросмотр, чтобы проверить макет.'}
    ]
  });
  return {state, account, history};
}

async function review() {
  const {app, BrowserWindow, ipcMain} = require('electron');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  app.disableHardwareAcceleration();
  await app.whenReady();
  await fs.mkdir(output, {recursive: true});
  const {state, account, history} = fixtures();
  ipcMain.handle('dock', (_event, action) => {
    switch (action) {
      case 'status': case 'region': case 'environment-check': return state;
      case 'history': return history;
      case 'terminal-attach': case 'terminal-sessions': return [];
      case 'account': return account;
      case 'release-github':return {...state,releaseSource:'github'};
      case 'release-check':return {available:false,version:state.version};
      case 'diagnostic-events':return [{time:new Date().toISOString(),action:'login',outcome:'error',category:'network'}];
      case 'firewall-check': return ['Domain','Private','Public'].map(name => ({name, enabled: true}));
      case 'files': return [{name: 'Программа.md', path: 'Программа.md', dir: false}];
      case 'references': return [];
      default: throw Error('Unexpected request in visual review: ' + action);
    }
  });

  for (const size of sizes) {
    assert.match(size, /^\d{3,4}x\d{3,4}$/);
    const [width, height] = size.split('x').map(Number);
    const win = new BrowserWindow({
      show: false, frame: false, skipTaskbar: true, useContentSize: true, width, height,
      enableLargerThanScreen: true,
      webPreferences: {
        offscreen: true, backgroundThrottling: false, preload: path.join(root, 'preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false
      }
    });
    // Windows can clamp initial bounds to the current desktop on a small
    // screen. Explicitly size the offscreen view, then assert real dimensions.
    win.setContentSize(width, height);
    const page = win.webContents;
    page.setWindowOpenHandler(() => ({action: 'deny'}));
    page.on('will-navigate', event => event.preventDefault());
    const js = code => page.executeJavaScript(code);
    async function until(condition) {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (await js(condition)) return;
        await delay(50);
      }
      throw Error('Timeout waiting for ' + condition + ' · ' + await js('document.body.innerText.slice(-500)'));
    }
    async function capture(name) {
      await js('document.fonts.ready.then(() => Promise.all(Array.from(document.images).filter(img => img.src).map(img => img.decode().catch(() => {throw Error(img.src)})))).then(() => true)');
      await delay(250);
      const dimensions = await js(`({
        width: innerWidth, height: innerHeight,
        overflow: Array.from(document.querySelectorAll('html,aside,main,#thread,dialog[open]'))
          .filter(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1)
          .map(element => (element.id || element.className || element.tagName) + ' +' + (element.scrollWidth - element.clientWidth) + 'px')
      })`);
      assert.equal(dimensions.width, width);
      assert.equal(dimensions.height, height);
      assert.deepEqual(dimensions.overflow, [], 'Horizontal overflow on ' + name + ' at ' + size);
      assert.ok(!win.isVisible());
      const image = await page.capturePage(undefined, {stayAwake: true});
      assert.deepEqual(image.getSize(), {width, height});
      const filename = path.join(output, name + '-' + size + '.png');
      await fs.writeFile(filename, image.toPNG());
      console.log(filename, dimensions.overflow.length ? 'Horizontal overflow: ' + dimensions.overflow.join(', ') : '');
    }
    try {
      await win.loadFile(path.join(root, 'index.html'));
      await until("!document.getElementById('new').disabled && document.querySelectorAll('#history button').length===5 && document.getElementById('account-name').textContent.includes('example.test') && document.getElementById('exit-ip').textContent.includes('203.0.113.24')");
      await js("document.getElementById('new').click()");
      await until("!document.getElementById('thread').textContent.includes('Афиша готова')");
      await capture('empty');
      await js("renderAccount({loggedIn:false})");
      assert.ok(await js("!el('chat-login').hidden && el('send').disabled"));
      await capture('signed-out');
      await js("refreshAccount()");
      await until("el('chat-login').hidden && !accountLoading");
      const motion=()=>js("(()=>{const matrix=new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.brand-wheel')).transform);return Math.atan2(matrix.b,matrix.a)})()");
      assert.equal(await js("getComputedStyle(document.querySelector('.brand-wheel')).animationDuration"),'32s');
      if(await js("el('brand-motion').getAttribute('aria-pressed')==='false'"))await js("el('brand-motion').click()");
      const first=await motion();
      await delay(180);
      const delta=Math.sin(await motion()-first);
      assert.ok(delta<0,'Emblem must turn counterclockwise in screen coordinates');
      await js("el('brand-motion').click()");
      await delay(120);
      const still=await motion();
      await delay(120);
      assert.equal(await motion(),still,'Emblem must pause');
      console.log('PASS counterclockwise emblem, 32s cycle and pause at '+size);
      await js("el('brand-motion').click(); el('settings-open').click()");
      await until("el('settings-dialog').open && !el('page-project').hidden");
      await capture('settings');
      await js("document.querySelector('[data-page=release]').click();el('release-github').click()");
      await until("el('release-location').textContent.includes('GitHub') && el('release-note').textContent.includes('актуальная')");
      await js("el('diagnostic-details').open=true");
      await until("el('diagnostic-events').textContent.includes('Сеть')");
      await capture('updates');
      await js("el('diagnostic-events').scrollIntoView({block:'end'})");
      await capture('diagnostics');
      await js("document.querySelector('[data-page=mcp]').click()");
      assert.ok(await js("!el('page-mcp').hidden && el('page-project').hidden"));
      await js("el('settings-close').click(); el('search-toggle').click(); el('history-search').value='афиша'; el('history-search').dispatchEvent(new Event('input'))");
      assert.equal(await js("el('history').children.length"),1);
      await js("el('search-toggle').click()");
      assert.equal(await js("el('history').children.length"),5);
      await js("document.querySelector('[popovertarget=chat-options]').click()");
      assert.ok(await js("el('chat-options').matches(':popover-open') && el('chat-options').getBoundingClientRect().right <= innerWidth"));
      await js("el('chat-options').hidePopover()");
      if(await js("document.body.classList.contains('closed')"))await js("el('toggle').click()");
      await js("el('route-open').click()");
      assert.ok(await js("el('settings-dialog').open && !el('page-network').hidden"));
      await js("el('settings-close').click()");
      if(width<=1030)await js("el('toggle').click()");
      const inspectorScroll = await js(`(() => {
        const exit = document.getElementById('exit-country');
        const inspector = exit.closest('aside');
        if (!inspector?.clientHeight || exit.getBoundingClientRect().bottom <= inspector.getBoundingClientRect().bottom) return null;
        const initial = inspector.scrollTop;
        inspector.scrollTop += document.getElementById('account-name').getBoundingClientRect().top - inspector.getBoundingClientRect().top - 55;
        return initial;
      })()`);
      if (inspectorScroll !== null) {
        await capture('profile');
        await js(`document.getElementById('exit-country').closest('aside').scrollTop = ${inspectorScroll}`);
      }
      await js("document.querySelector('#history button').click()");
      await until("document.getElementById('thread').textContent.includes('Афиша готова')");
      await capture('chat');
      await js("document.getElementById('open-setup').click()");
      await until("document.getElementById('setup-dialog').open && document.getElementById('firewall-state').textContent.length > 0 && !document.getElementById('setup-login').disabled");
      await capture('setup');
      await js("el('setup-dialog').close();showRecovery([{name:'settings.json',blocked:true},{name:'workspace.json',blocked:true}]);el('recovery-reset').click()");
      await capture('recovery');
    } finally {
      win.destroy();
    }
  }
}

if (process.versions.electron) {
  const {app} = require('electron');
  app.on('window-all-closed', () => {});
  review().then(() => app.exit(0), error => {console.error(error); app.exit(1);});
} else {
  runHidden().catch(error => {console.error(error); process.exitCode = 1;});
}
