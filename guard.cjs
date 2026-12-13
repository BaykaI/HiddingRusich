const {execFile} = require('node:child_process');
const execute = require('node:util').promisify(execFile);
const path = require('node:path');
const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const file = path.join(__dirname,'firewall.ps1');
async function ensureGuard(exe, allowSetup=true) {
  const encoded = Buffer.from(exe,'utf16le').toString('base64');
  const verify = () => execute(ps,['-NoProfile','-ExecutionPolicy','Bypass','-File',file,'-EncodedPath',encoded],{windowsHide:true});
  try { await verify(); return; } catch (e) {
    if (String(e.stderr).includes('FIREWALL_DISABLED')) throw Error('Терминал заблокирован. Включите брандмауэр Windows для всех трёх сетевых профилей.');
    if(e.code===10 && !allowSetup)throw Error('Для проверки аккаунта нажмите «Обновить»: Windows запросит настройку сетевого правила.');
    if (e.code !== 10) throw Error('Не удалось проверить сетевую защиту Windows.');
  }
  // Elevate only a fixed firewall operation, never a user-selected executable or script.
  // Inline the audited script so the elevated process runs the exact bytes read here.
  const source = await require('node:fs/promises').readFile(file,'ascii');
  const cmd = '& { ' + source + '\n} -EncodedPath ' + "'" + encoded + "' -Install";
  const payload = Buffer.from(cmd,'utf16le').toString('base64');
  await execute(ps,['-NoProfile','-Command',
    "$ErrorActionPreference='Stop'; $p=Start-Process -FilePath ([Environment]::SystemDirectory + '\\WindowsPowerShell\\v1.0\\powershell.exe') -Verb RunAs -ArgumentList '-NoProfile -EncodedCommand " + payload + "' -Wait -PassThru;exit $p.ExitCode"],{windowsHide:true});
  await verify();
}
module.exports = {ensureGuard};
