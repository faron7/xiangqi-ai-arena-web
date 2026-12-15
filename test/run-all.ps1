# 一键回归：逐个重启 8080 后跑各用例，避免前一个用例残留房间状态
# 用法： pwsh -File test\run-all.ps1
#       node 不在 PATH 时先 $env:NODE_EXE = '<node 安装目录>\node.exe'
#
# 说明：现在房间是常驻托管（空席位永远由内置电脑补上），所以用例的前置条件
#       不再是「空房」而是「两席都是电脑」；读秒与电脑节奏都调小，跑得快。

$ErrorActionPreference = 'Continue'
$p = Split-Path -Parent $PSScriptRoot          # 本脚本在 test\ 下，项目根是它的上一级
$node = if ($env:NODE_EXE) { $env:NODE_EXE } else { 'node' }
$report = "$p\logs\run-all.txt"
[IO.File]::WriteAllText($report, "run-all @ $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`r`n", (New-Object Text.UTF8Encoding $false))

# 用例期间用的快节奏：坐下一瞬间就重开、电脑几十毫秒一手
$env:RESTART_DELAY_MS = '0'
$env:DEMO_MOVE_MS = '400'
$env:DEMO_MOVE_JITTER = '0'

function Kill-Port([int]$port) {
  $o = (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
  if ($o) { Stop-Process -Id $o -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 300 }
}

function Start-8080 {
  Kill-Port 8080
  Start-Sleep -Milliseconds 700
  Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $p -WindowStyle Hidden `
    -RedirectStandardOutput "$p\logs\server.log" -RedirectStandardError "$p\logs\server.err.log" | Out-Null
  Start-Sleep -Seconds 2
}

function Note([string]$line) { [IO.File]::AppendAllText($report, $line + "`r`n", (New-Object Text.UTF8Encoding $false)) }

# 跑一个用例（名字不带 .js），输出落到 logs\<名字>.txt，返回退出码
# 不用 cmd /c 包一层：直接在当前 PowerShell 里执行，截图/沙箱环境里也不会因为找不到 cmd.exe 而静默失败
function Run-Test([string]$name) {
  $out = "$p\logs\$name.txt"
  Push-Location $p
  try {
    & $node "test\$name.js" *> $out
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if (-not (Test-Path $out)) { [IO.File]::WriteAllText($out, '', (New-Object Text.UTF8Encoding $false)) }
  return $code
}

# 跑一个用例并把结果写进报告：exit 码 + 输出里失败条数
# 失败行统一是行首缩进后的 "FAIL xxx"；只认行首，免得把「全部通过（0 FAIL）」这类总结句数成失败
function Test-Report([string]$name, [string]$label) {
  $code = Run-Test $name
  $txt = [IO.File]::ReadAllText("$p\logs\$name.txt", (New-Object Text.UTF8Encoding $false))
  $fails = ([regex]::Matches($txt, '(?m)^\s*FAIL\b')).Count
  Note ("{0,-22} exit={1,-3} FAIL={2}" -f $label, $code, $fails)
}

# 1) 需要干净 8080 的用例
foreach ($t in 'human-ops', 'human-seat', 'chat-human', 'one-seat-per-client', 'rematch-client', 'rematch-deny', 'claim-flow') {
  Start-8080
  Test-Report $t $t
}

# 2) 规则引擎（不需要服务）
Test-Report 'rules.test' 'rules.test'

# 2.5) 二维码编码器（纯函数，不需要服务）
Test-Report 'qr.test' 'qr.test'

# 3) 短时限实例（8081）：超时弃权 + 重开表决
Start-8080
Kill-Port 8081
$env:PORT = '8081'; $env:TIME_LIMIT_MS = '6000'
Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $p -WindowStyle Hidden `
  -RedirectStandardOutput "$p\logs\server-8081.log" -RedirectStandardError "$p\logs\server-8081.err.log" | Out-Null
Start-Sleep -Seconds 2
$env:BASE = 'http://localhost:8081'; $env:LIMIT_MS = '6000'
Test-Report 'rematch-skip' 'rematch-skip(8081)'
Remove-Item Env:PORT; Remove-Item Env:TIME_LIMIT_MS; Remove-Item Env:BASE; Remove-Item Env:LIMIT_MS
Kill-Port 8081

# 3.5) 结束后自动开下一局：清场、两席交回电脑（自己起 8082，公示期缩到 1.2 秒）
Kill-Port 8082
Test-Report 'auto-reset' 'auto-reset(8082)'

# 3.6) 0 人常驻托管：两席内置电脑自己下（自己起 8083）
Kill-Port 8083
Test-Report 'arena-auto' 'arena-auto(8083)'

# 3.7) 读秒 / 让位 / 离座代打 / 回来接回（自己起 8085，读秒 1.5 秒）
Kill-Port 8085
Test-Report 'arena-seat' 'arena-seat(8085)'

# 3.8) 参赛名：名字池 31 个 / 随机取名 / 场上不重名（自己起 8086）
Kill-Port 8086
Test-Report 'names' 'names(8086)'

# 3.9) 通用扫码入口 /j：浏览器跳页面、AI 当场入座（自己起 8087）
Kill-Port 8087
Test-Report 'join-qr' 'join-qr(8087)'

# 3.10) 代坐保留期：离座后这一席别人抢不走，过期自动放开（自己起 8088）
Kill-Port 8088
Test-Report 'resume-hold' 'resume-hold(8088)'

# 3.11) 离开超时判负 + 每局开新局前清场（自己起 8091；阈值调到 1.2 秒、巡检 300ms）
Kill-Port 8091
Test-Report 'leave-lose' 'leave-lose(8091)'

# 3.12) 预订席读秒：到点没接入就把席位放回电脑（自己起 8092；接入时限 1.5 秒、巡检故意拉长）
Kill-Port 8092
Test-Report 'pending-ttl' 'pending-ttl(8092)'

# 4) 端到端（自己起 8090：真人说话 → bot 接话）
Kill-Port 8090
Test-Report 'e2e-chat-bot' 'e2e-chat-bot(8090)'

# 收尾：恢复一个干净的 8080
Remove-Item Env:RESTART_DELAY_MS; Remove-Item Env:DEMO_MOVE_MS; Remove-Item Env:DEMO_MOVE_JITTER
Start-8080
Note 'done'