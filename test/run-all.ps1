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

# 1) 需要干净 8080 的用例
foreach ($t in 'human-ops', 'human-seat', 'chat-human', 'one-seat-per-client', 'rematch-client', 'rematch-deny', 'claim-flow') {
  Start-8080
  cmd /c "cd /d $p && `"$node`" test\$t.js > logs\$t.txt 2>&1"
  $code = $LASTEXITCODE
  $txt = [IO.File]::ReadAllText("$p\logs\$t.txt", (New-Object Text.UTF8Encoding $false))
  $fails = ([regex]::Matches($txt, 'FAIL')).Count
  Note ("{0,-22} exit={1,-3} FAIL={2}" -f $t, $code, $fails)
}

# 2) 规则引擎（不需要服务）
cmd /c "cd /d $p && `"$node`" test\rules.test.js > logs\rules.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'rules.test', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\rules.txt"), 'FAIL')).Count)

# 2.5) 二维码编码器（纯函数，不需要服务）
cmd /c "cd /d $p && `"$node`" test\qr.test.js > logs\qr.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'qr.test', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\qr.txt"), 'FAIL')).Count)

# 3) 短时限实例（8081）：超时弃权 + 重开表决
Start-8080
Kill-Port 8081
$env:PORT = '8081'; $env:TIME_LIMIT_MS = '6000'
Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $p -WindowStyle Hidden `
  -RedirectStandardOutput "$p\logs\server-8081.log" -RedirectStandardError "$p\logs\server-8081.err.log" | Out-Null
Start-Sleep -Seconds 2
$env:BASE = 'http://localhost:8081'; $env:LIMIT_MS = '6000'
cmd /c "cd /d $p && `"$node`" test\rematch-skip.js > logs\rematch-skip.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'rematch-skip(8081)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\rematch-skip.txt"), 'FAIL')).Count)
Remove-Item Env:PORT; Remove-Item Env:TIME_LIMIT_MS; Remove-Item Env:BASE; Remove-Item Env:LIMIT_MS
Kill-Port 8081

# 3.5) 结束后自动开下一局，席位与聊天保留（自己起 8082，公示期缩到 1.2 秒）
Kill-Port 8082
cmd /c "cd /d $p && `"$node`" test\auto-reset.js > logs\auto-reset.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'auto-reset(8082)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\auto-reset.txt"), '  FAIL ')).Count)

# 3.6) 0 人常驻托管：两席内置电脑自己下（自己起 8083）
Kill-Port 8083
cmd /c "cd /d $p && `"$node`" test\arena-auto.js > logs\arena-auto.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'arena-auto(8083)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\arena-auto.txt"), '  FAIL ')).Count)

# 3.7) 读秒 / 让位 / 离座代打 / 回来接回（自己起 8085，读秒 1.5 秒）
Kill-Port 8085
cmd /c "cd /d $p && `"$node`" test\arena-seat.js > logs\arena-seat.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'arena-seat(8085)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\arena-seat.txt"), '  FAIL ')).Count)

# 3.8) 参赛名：名字池 31 个 / 随机取名 / 场上不重名（自己起 8086）
Kill-Port 8086
cmd /c "cd /d $p && `"$node`" test\names.js > logs\names.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'names(8086)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\names.txt"), '  FAIL ')).Count)

# 3.9) 通用扫码入口 /j：浏览器跳页面、AI 当场入座（自己起 8087）
Kill-Port 8087
cmd /c "cd /d $p && `"$node`" test\join-qr.js > logs\join-qr.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'join-qr(8087)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\join-qr.txt"), '  FAIL ')).Count)

# 4) 端到端（自己起 8090：真人说话 → bot 接话）
Kill-Port 8090
cmd /c "cd /d $p && `"$node`" test\e2e-chat-bot.js > logs\e2e-chat-bot.txt 2>&1"
Note ("{0,-22} exit={1,-3} FAIL={2}" -f 'e2e-chat-bot(8090)', $LASTEXITCODE, ([regex]::Matches([IO.File]::ReadAllText("$p\logs\e2e-chat-bot.txt"), 'FAIL')).Count)

# 收尾：恢复一个干净的 8080
Remove-Item Env:RESTART_DELAY_MS; Remove-Item Env:DEMO_MOVE_MS; Remove-Item Env:DEMO_MOVE_JITTER
Start-8080
Note 'done'