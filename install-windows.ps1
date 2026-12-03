# YixiuGateway Windows 自动部署脚本
# 用法：把本脚本与 gateway.js、config.example.json 放在同一文件夹，右键用 PowerShell 运行。
# 脚本只做本地安装：建文件夹、复制程序、生成配置模板、建开机自启任务、启动网关。
# 脚本不包含任何 API key，也不联网下载文件；key 需你自己填进 config.json。

$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$dst = 'C:\YixiuGateway'

Write-Host '== YixiuGateway 自动部署 =='

# 1. 检查 Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host '未找到 Node.js。请先到 https://nodejs.org 下载安装 LTS 版，再重新运行本脚本。' -ForegroundColor Yellow
    exit 1
}
Write-Host ("Node.js: " + (& node --version))

# 2. 建文件夹并复制程序
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item (Join-Path $src 'gateway.js') (Join-Path $dst 'gateway.js') -Force
Copy-Item (Join-Path $src 'config.example.json') (Join-Path $dst 'config.example.json') -Force
Write-Host "程序已复制到 $dst"

# 3. 生成 config.json（已存在则不覆盖）
$cfg = Join-Path $dst 'config.json'
if (-not (Test-Path $cfg)) {
    Copy-Item (Join-Path $dst 'config.example.json') $cfg
    Write-Host '已生成 config.json，请打开它填入三家的 key 与 Cloudflare Account ID。' -ForegroundColor Yellow
    Start-Process notepad.exe $cfg
} else {
    Write-Host 'config.json 已存在，保留原配置。'
}

# 4. 建开机自启任务（登录时启动）
$taskName = 'YixiuGateway'
$action = New-ScheduledTaskAction -Execute 'node.exe' -Argument 'gateway.js' -WorkingDirectory $dst
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host '已建开机自启任务 YixiuGateway。'

# 5. 立即启动并打开仪表盘
Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 2
Start-Process 'http://127.0.0.1:3427/'
Write-Host '完成。仪表盘：http://127.0.0.1:3427/ ；软件接口：http://127.0.0.1:3427/v1 ，模型填 group/free-eco。'
