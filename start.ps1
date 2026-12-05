# 一键启动「我的工作台」
#
# 为什么需要这个脚本：直接用 `node server.js` 启动时，如果服务已经在运行，
# 会抛出 EADDRINUSE（端口被占用）的红色错误堆栈，看起来像项目坏了。
# 实际上服务好好的，只是不能同时跑两个。这里先探测端口，已经在跑就直接开浏览器。
#
# 用法：右键 →「使用 PowerShell 运行」，或在终端里 .\start.ps1
# 可选：.\start.ps1 -Port 8762 换端口

param(
    [int]$Port = 8761
)

$ErrorActionPreference = 'Stop'
# 切到脚本所在目录：双击运行时当前目录可能是 System32
Set-Location -LiteralPath $PSScriptRoot

$url = "http://127.0.0.1:$Port/"

function Test-PortInUse {
    param([int]$P)
    # 优先用 Get-NetTCPConnection（Windows 8+）；取不到时退回 .NET 探测
    try {
        return [bool](Get-NetTCPConnection -LocalPort $P -State Listen -ErrorAction SilentlyContinue)
    } catch {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $client.Connect('127.0.0.1', $P)
            return $true
        } catch {
            return $false
        } finally {
            $client.Dispose()
        }
    }
}

function Test-IsOurServer {
    param([string]$U)
    # 只认本项目：别的程序也可能占着 8761，那种情况不能当成功
    try {
        $r = Invoke-WebRequest -Uri "${U}api/ping" -UseBasicParsing -TimeoutSec 3
        return ($r.StatusCode -eq 200 -and $r.Content -match 'my-workbench')
    } catch {
        return $false
    }
}

Write-Host ''
Write-Host '  我的工作台' -ForegroundColor Cyan
Write-Host "  目标地址：$url" -ForegroundColor DarkGray
Write-Host ''

# ---------- 已经在跑：直接开浏览器 ----------
if (Test-PortInUse -P $Port) {
    if (Test-IsOurServer -U $url) {
        Write-Host "  服务已经在运行，直接打开浏览器。" -ForegroundColor Green
        Start-Process $url
        Write-Host ''
        Write-Host '  如果浏览器里看到的不是最新内容，按 Ctrl+F5 强制刷新。' -ForegroundColor DarkGray
        Write-Host ''
        Write-Host '  按任意键关闭此窗口…' -ForegroundColor DarkGray
        $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
        exit 0
    }
    # 端口被别的程序占了：说清楚是谁，别让用户以为是自己项目的问题
    $owner = (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1).OwningProcess
    # 不用 `$x = if (...) {...}` 的写法：Windows PowerShell 5.1 不支持把 if 表达式赋给变量
    $pname = '未知程序'
    if ($owner) {
        $p = Get-Process -Id $owner -ErrorAction SilentlyContinue
        if ($p) { $pname = $p.ProcessName }
    }
    Write-Host "  端口 $Port 被「$pname」占用了，但它不是这个项目。" -ForegroundColor Yellow
    Write-Host "  换个端口试试：.\start.ps1 -Port 8762" -ForegroundColor Yellow
    Write-Host ''
    Write-Host '  按任意键关闭此窗口…' -ForegroundColor DarkGray
    $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
    exit 1
}

# ---------- 没在跑：启动 ----------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host '  没有找到 node。请先安装 Node.js（https://nodejs.org）。' -ForegroundColor Red
    Write-Host ''
    Write-Host '  按任意键关闭此窗口…' -ForegroundColor DarkGray
    $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
    exit 1
}

Write-Host '  正在启动服务…' -ForegroundColor DarkGray
# 服务在前台跑，这个窗口就是它的控制台；关窗口即停止服务
$started = $false
$proc = Start-Process -FilePath 'node' -ArgumentList @('server.js', "$Port") -PassThru -NoNewWindow

# 等它就绪再开浏览器，否则浏览器会看到「无法访问」
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-IsOurServer -U $url) { $started = $true; break }
    if ($proc.HasExited) { break }
}

if ($started) {
    Write-Host "  已启动：$url" -ForegroundColor Green
    Start-Process $url
    Write-Host ''
    Write-Host '  保持这个窗口开着；关掉它就会停止服务。' -ForegroundColor DarkGray
    Write-Host '  按 Ctrl+C 也可以停止。' -ForegroundColor DarkGray
    Write-Host ''
    # 等 node 进程结束，让窗口一直挂着
    $proc.WaitForExit()
} else {
    Write-Host '  启动失败。' -ForegroundColor Red
    Write-Host '  常见原因：端口被占用、node 版本过低、或文件被移动过。' -ForegroundColor DarkGray
    Write-Host "  可以换端口再试：.\start.ps1 -Port 8762" -ForegroundColor DarkGray
    Write-Host ''
    Write-Host '  按任意键关闭此窗口…' -ForegroundColor DarkGray
    $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
    exit 1
}
