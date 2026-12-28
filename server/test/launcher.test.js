import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { makeLaunchPs1, makeStartVbs, makeStopVbs, makeStopBat, makeLaunchSh, makeStartCommand } = require('../../scripts/launcher.js');

test('launch.ps1 支持版本升级：探测旧版本端口、调用退出接口、等待退出后再启动新版本', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /function Get-VoidServerInfo/);
  assert.match(ps, /\/api\/version/);
  assert.match(ps, /function Invoke-VoidExit/);
  assert.match(ps, /\/api\/server\/exit/);
  assert.match(ps, /\/api\/server\/quit/);
  assert.match(ps, /function Wait-VoidPortClosed/);
  assert.ok(!ps.includes('runtime.json'), '只检查期望端口，不探测其他端口');
  assert.match(ps, /\$action = 'upgrade'/);
  assert.match(ps, /Invoke-VoidExit \$upgradePort/);
  assert.match(ps, /Wait-VoidPortClosed \$upgradePort/);
  assert.match(ps, /\$oldRootRe/);
  assert.match(ps, /if \(Test-Port \$desired\) \{ \$si = Get-VoidServerInfo \$desired \}/, '版本检查只针对期望端口');
  assert.match(ps, /Compare-VoidVersion \$si\.version \$curVer/);
});

test('launch.ps1 含 desired/running 双端口与 -Plan 钩子', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /param\(\[switch\]\$NoBrowser, \[switch\]\$NoShortcut, \[switch\]\$Plan/);
  assert.match(ps, /'data\\port\.txt'/);
  assert.match(ps, /'data\\runtime-port\.txt'/);
  assert.match(ps, /\$desired/);
  assert.match(ps, /\$running/);
  assert.match(ps, /PLAN desired=\{0\} running=\{1\} alive=\{2\} action=\{3\} cur=\{4\} old=\{5\} oldPort=\{6\} openPort=\{7\}/);
  assert.match(ps, /-f \$desired, \$running, \[int\]\$alive, \$action, \$curVer, \$oldVer, \$upgradePort, \$openPort/);
  assert.match(ps, /访问地址: http:\/\/127\.0\.0\.1:\{0\}\//);
  assert.match(ps, /-f \$running/);
  assert.match(ps, /-f \$openPort/);
});

test('launch.ps1 结束旧实例前有安全校验（只杀本应用）', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /runtime\\node\.exe/);
  assert.match(ps, /server\\\\index\\\.js/, '命令行匹配 server\\\\index\\.js（PS 正则转义）');
  assert.match(ps, /Stop-Process/);
  assert.match(ps, /WARN/, '非本应用进程要打印告警而不是杀掉');
});

test('launch.ps1 保留原有能力（快捷方式 / 关联子命令 / 浏览器）', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /Void\.lnk/);
  assert.match(ps, /Set-VoidAssoc/);
  assert.match(ps, /\?open=/);
  assert.match(ps, /22222/, '默认端口写入脚本');
});

test('launch.ps1 已在运行时只开浏览器并立即退出（打开文件不重写快捷方式/关联）', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  const early = ps.indexOf('已在运行：只打开浏览器');
  assert.ok(early > -1, '存在 action=open 的早退分支');
  const seg = ps.slice(early, early + 400);
  assert.match(seg, /exit 0/);
  assert.ok(ps.indexOf('Void.lnk') > -1, '存在桌面快捷方式检查');
  assert.ok(ps.indexOf('Void.lnk') < early, '快捷方式版本检查出现在 open 早退之前（但仅 start/restart 执行）');
  assert.match(ps, /if \(-not \$NoShortcut -and \$action -ne 'open'\)/);
  const apply = ps.indexOf("try { Set-VoidAssoc 'apply' } catch { }");
  assert.ok(apply > early, '关联静默校正只在 open 早退之后（真正启动时）执行');
  assert.ok(!ps.includes('$pref.enabled) { Set-VoidAssoc'), '启动时强制应用关联，不再受 enabled 偏好开关限制');
});

test('launch.ps1 按版本决定是否更新桌面快捷方式', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /function Get-VoidVersion/);
  assert.match(ps, /function Compare-VoidVersion/);
  assert.match(ps, /version\.txt/);
  assert.match(ps, /Compare-VoidVersion \$oldVer \$curVer/);
  assert.match(ps, /Split-Path -Parent \$target/);
  assert.match(ps, /start-hidden\.vbs/);
  assert.match(ps, /\$lnk\.TargetPath = \$wscript/);
  assert.match(ps, /\$lnk\.Arguments = '\/\/nologo/);
});

test('launch.ps1 含 -Assoc 子命令与启动自查，且不再有 WScript 首启弹窗', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /\[string\]\$Assoc = ''/);
  assert.match(ps, /function Set-VoidAssoc/);
  assert.match(ps, /if \(\$Assoc\) \{ Set-VoidAssoc \$Assoc; exit 0 \}/);
  assert.match(ps, /file-assoc\.json/);
  assert.match(ps, /ports\\' \+ \$desired/, '偏好改读端口数据目录');
  assert.match(ps, /'\.pdf'/, '扩展名含 .pdf');
  assert.match(ps, /'\.txt'/, '扩展名含 .txt');
  assert.ok(!ps.includes("', '.bat')"), '可选扩展名不含 .bat');
  assert.match(ps, /foreach \(\$e in @\('\.bat'\)\)/, '始终清理历史 .bat 的 Void 登记');
  assert.match(ps, /\$p\.selected/, '按偏好里的 selected 逐扩展设置/移除');
  assert.match(ps, /Where-Object \{ \$_ -ne '\.txt' \}/, '无偏好时默认不关联 .txt');
  assert.match(ps, /\[string\]\$AssocPort = ''/, '支持 -AssocPort 关联当前服务端口');
  assert.match(ps, /\[int\]\$AssocPort/, '按当前端口读取端口数据目录的文件关联偏好');
  assert.ok(!ps.includes('assoc-prompted'), '移除了旧的首启 WScript 关联弹窗');
  assert.match(ps, /DeleteSubKeyTree/, '删 UserChoice 才能成为默认程序');
  assert.ok(!/DeleteSubKeyTree\([^\n]*UserChoiceLatest/.test(ps), '不能删除新版 Windows 的 UserChoiceLatest');
  assert.match(ps, /SHChangeNotify/, '设置后广播 SHCNE_ASSOCCHANGED 刷新 Shell 关联');
});

test('文件关联命令指向共享目录的稳定启动器，不随版本目录变化', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /wscript\.exe/);
  assert.ok(ps.includes("$openVbs = Join-Path $dh 'bin\\void-open.vbs'"));
  assert.ok(!ps.includes("Join-Path $scriptDir 'open.vbs'"));
  assert.ok(ps.includes("Set-RegDefault $cu 'Software\\Classes\\Void\\shell\\open\\command'"));
  assert.ok(ps.includes('if (-not $changed) { return }'), '注册表值未变化时不重复写入');
  assert.match(ps, /SHChangeNotify/);
});

test('隐藏启动/停止入口经 wscript 调 launch.ps1，不留控制台', () => {
  for (const vbs of [makeStartVbs(), makeStopVbs()]) {
    assert.match(vbs, /WindowStyle Hidden/);
    assert.match(vbs, /launch\.ps1/);
    assert.match(vbs, /sh\.Run cmd, 0, False/, '0 = 隐藏窗口');
    assert.ok(!/[^\x00-\x7F]/.test(vbs), 'VBS 保持纯 ASCII');
  }
  assert.match(makeStopVbs(), /-Stop/);
});

test('node 以 Hidden 启动，且提供 -Stop 子命令', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /\[switch\]\$Stop/);
  assert.match(ps, /-WindowStyle Hidden/);
  assert.ok(!ps.includes('-WindowStyle Minimized'), '不再使用最小化黑框');
  assert.match(ps, /if \(\$Stop\) \{/);
  assert.match(ps, /Stop-Process/);
});

test('stop.bat 自带停止逻辑：按 runtime-pid.txt 的 PID 强杀，端口查 PID 兜底，taskkill /F /T', () => {
  const bat = makeStopBat();
  assert.match(bat, /@echo off/);
  assert.match(bat, /set "DF_ROOT=%~dp0"/);
  assert.match(bat, /powershell .*-EncodedCommand /);
  const b64 = bat.match(/-EncodedCommand (\S+)/)[1];
  const ps = Buffer.from(b64, 'base64').toString('utf16le');
  assert.match(ps, /runtime-pid\.txt/, '读取启动时写入的 PID 文件');
  assert.match(ps, /runtime-port\.txt/, '端口记录用于兜底查 PID');
  assert.match(ps, /taskkill\.exe \/F \/T \/PID/, '强制杀整棵进程树');
  assert.match(ps, /runtime\\node\.exe/, '按本包 runtime\\node.exe 识别进程');
  assert.match(ps, /server\\\\index\\\.js/, '命令行匹配 server\\index.js（兼容 / 与 \\）');
  assert.match(ps, /Get-NetTCPConnection/, '端口 -> PID 查询');
  assert.match(ps, /未完全停止|已停止|未发现/, '输出停止结果');
});

test('launch.sh 含 desired 优先、nc 存活探测与 --plan 钩子', () => {
  const sh = makeLaunchSh({ port: 22222 });
  assert.match(sh, /data\/port\.txt/);
  assert.match(sh, /data\/runtime-port\.txt/);
  assert.match(sh, /--plan/);
  assert.match(sh, /PLAN desired=/);
  assert.match(sh, /nc -z 127\.0\.0\.1 "\$RUNNING"/);
  assert.match(sh, /exec "\$DIR\/runtime\/node" "server\/index\.js"/);
  assert.match(sh, /访问地址: \$URL/);
  assert.match(sh, /访问地址: http:\/\/127\.0\.0\.1:\$\{RUNNING\}/);
});

test('launch.sh 支持版本升级：探测版本、调用退出接口并在端口释放后启动新版本', () => {
  const sh = makeLaunchSh({ port: 22222 });
  assert.match(sh, /\/api\/version/);
  assert.match(sh, /\/api\/server\/exit/);
  assert.match(sh, /\/api\/server\/quit/);
  assert.match(sh, /ACTION="upgrade"/);
  assert.ok(!sh.includes('runtime.json'), '只检查期望端口，不探测其他端口');
  assert.match(sh, /ver_cmp/);
  assert.match(sh, /oldPort=\$\{OLD_PORT\}/);
});

test('start.command 只转发到 launch.sh', () => {
  const sc = makeStartCommand();
  assert.match(sc, /exec "\$DIR\/script\/launch\.sh" "\$@"/);
});

test('launch.ps1 可选注入包内 opencode 到 PATH（不传则维持现状）', () => {
  const withOc = makeLaunchPs1({ port: 22222, opencodeDir: 'opencode' });
  assert.match(withOc, /\$ocDir = Join-Path \$root 'opencode'/);
  assert.match(withOc, /\$env:PATH = \$ocDir \+ ';' \+ \$env:PATH/);
  assert.ok(
    withOc.indexOf('$env:PATH') < withOc.indexOf('Start-Process'),
    'PATH 注入必须出现在启动服务之前',
  );

  const plain = makeLaunchPs1({ port: 22222 });
  assert.ok(!plain.includes('$ocDir'), '不传 opencodeDir 时不含包内 opencode 注入');
  assert.match(plain, /\$shareBin/, '启动器会把共享 bin 注入 PATH');
});

test('launch.ps1 读 startup-prefs.json：默认隐藏，取消后以 Normal 窗口启动 node', () => {
  const ps = makeLaunchPs1({ port: 22222 });
  assert.match(ps, /startup-prefs\.json/);
  assert.match(ps, /\$hideServer = \$true/);
  assert.match(ps, /if \(\$sp\.hide -eq \$false\) \{ \$hideServer = \$false \}/);
  assert.match(ps, /if \(\$hideServer\) \{/);
  assert.match(ps, /-WindowStyle Hidden -RedirectStandardOutput \$logOut -RedirectStandardError \$logErr/);
  assert.match(ps, /-WindowStyle Normal/);
});
