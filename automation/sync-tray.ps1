# 네이버 동기화가 잘 돌고 있는지 트레이 아이콘으로 보여 준다. 동기화는 작업 스케줄러가 하고, 여기서는 기록만 읽는다.
#   초록: 정상   회색: PC를 켠 직후라 첫 동기화를 기다리는 중   빨강: 20분 넘게 동기화가 없거나 네이버 로그인이 풀림
#
#   powershell -ExecutionPolicy Bypass -File automation\sync-tray.ps1 -Install   지금 켜고, 윈도우에 로그인할 때마다 켜지게 한다
#   powershell -ExecutionPolicy Bypass -File automation\sync-tray.ps1 -Remove    자동으로 켜지지 않게 한다
#   powershell -ExecutionPolicy Bypass -File automation\sync-tray.ps1 -Status    아이콘 없이 지금 상태만 글자로 보여 준다
param(
    [switch]$Install,
    [switch]$Remove,
    [switch]$Status,
    [string]$LogFile = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $LogFile) { $LogFile = Join-Path $root 'outputs\naver-club-sync.log' }
$staleAfter = [TimeSpan]::FromMinutes(20)

$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) '동아리실 동기화 상태.lnk'
$launcher = Join-Path $PSScriptRoot 'sync-tray.vbs'

if ($Remove) {
    if (Test-Path $shortcut) { Remove-Item $shortcut }
    Write-Host '윈도우를 켤 때 자동으로 켜지지 않게 했어요. 지금 떠 있는 아이콘은 오른쪽 클릭 → 끄기로 닫아 주세요.'
    return
}
if ($Install) {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $link.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $link.Arguments = "//B //Nologo `"$launcher`""
    $link.WorkingDirectory = $root
    $link.Save()
    Start-Process $link.TargetPath -ArgumentList $link.Arguments
    Write-Host '트레이 아이콘을 켰어요. 앞으로 윈도우에 로그인하면 저절로 켜져요.'
    return
}

# 기록의 끝부분에서 마지막 성공·실패를 찾는다. 기록 시각은 UTC라 이 PC 시각으로 바꾼다.
function Read-SyncLog {
    $result = @{ LastOk = [DateTime]::MinValue; LastFail = [DateTime]::MinValue; Reason = '' }
    if (-not (Test-Path $LogFile)) { return $result }
    foreach ($line in (Get-Content $LogFile -Encoding UTF8 -Tail 300)) {
        if ($line -notmatch '^\[([^\]]+)\] (서버 반영: |실패: )(.*)$') { continue }
        $kind = $Matches[2]
        $text = $Matches[3]
        $at = [DateTimeOffset]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture).LocalDateTime
        if ($kind -eq '서버 반영: ') { $result.LastOk = $at }
        else { $result.LastFail = $at; $result.Reason = $text }
    }
    return $result
}

# $waitingSince: 아이콘을 켰거나 PC가 절전에서 깬 시각. 꺼져 있던 동안을 고장으로 보지 않으려고 쓴다.
function Get-SyncState([DateTime]$now, [DateTime]$waitingSince) {
    $log = Read-SyncLog
    $okText = if ($log.LastOk -eq [DateTime]::MinValue) { '기록 없음' }
        elseif ($log.LastOk.Date -eq $now.Date) { $log.LastOk.ToString('HH:mm') }
        else { $log.LastOk.ToString('M/d HH:mm') }

    if ($log.LastFail -gt $log.LastOk -and $log.Reason -match 'NAVER_LOGIN_REQUIRED') {
        return @{ Color = 'Red'; Text = '네이버 로그인이 풀렸어요'; Detail = '아이콘을 오른쪽 클릭하고 [네이버 다시 로그인]을 눌러 주세요.' }
    }
    if ($now - $log.LastOk -le $staleAfter) {
        return @{ Color = 'Green'; Text = "정상 · 마지막 동기화 $okText"; Detail = '' }
    }
    if ($now - $waitingSince -le $staleAfter) {
        return @{ Color = 'Gray'; Text = "동기화 기다리는 중 · 마지막 $okText"; Detail = '' }
    }
    $detail = '20분 넘게 네이버 예약을 읽지 못했어요.'
    if ($log.LastFail -gt $log.LastOk) { $detail += " 이유: $($log.Reason)" }
    return @{ Color = 'Red'; Text = "동기화 멈춤 · 마지막 $okText"; Detail = $detail }
}

if ($Status) {
    $state = Get-SyncState (Get-Date) ([DateTime]::MinValue)
    Write-Output "$($state.Color): $($state.Text) $($state.Detail)".Trim()
    return
}

# 두 번 켜도 아이콘은 하나만 띄운다.
$isFirst = $false
$mutex = New-Object Threading.Mutex($true, 'JoyRoomResSyncTray', [ref]$isFirst)
if (-not $isFirst) { return }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function New-DotIcon([Drawing.Color]$color) {
    $bitmap = New-Object Drawing.Bitmap 32, 32
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = 'AntiAlias'
    $brush = New-Object Drawing.SolidBrush $color
    $pen = New-Object Drawing.Pen ([Drawing.Color]::White), 3
    $graphics.FillEllipse($brush, 3, 3, 26, 26)
    $graphics.DrawEllipse($pen, 3, 3, 26, 26)
    $graphics.Dispose()
    return [Drawing.Icon]::FromHandle($bitmap.GetHicon())
}
$icons = @{
    Green = New-DotIcon ([Drawing.Color]::FromArgb(22, 163, 74))
    Gray  = New-DotIcon ([Drawing.Color]::FromArgb(120, 120, 120))
    Red   = New-DotIcon ([Drawing.Color]::FromArgb(220, 38, 38))
}

$menu = New-Object Windows.Forms.ContextMenuStrip
$statusItem = $menu.Items.Add('확인 중')
$statusItem.Enabled = $false
[void]$menu.Items.Add('-')
$menu.Items.Add('동기화 기록 보기').add_Click({ Start-Process notepad.exe -ArgumentList "`"$LogFile`"" })
$menu.Items.Add('네이버 다시 로그인').add_Click({
    $script = Join-Path $PSScriptRoot 'naver-club-sync.js'
    Start-Process cmd.exe -WorkingDirectory $root -ArgumentList "/k node --use-system-ca `"$script`" --setup-login"
})
[void]$menu.Items.Add('-')
$menu.Items.Add('끄기').add_Click({ [Windows.Forms.Application]::Exit() })

$tray = New-Object Windows.Forms.NotifyIcon
$tray.ContextMenuStrip = $menu
$tray.Icon = $icons.Gray
$tray.Visible = $true

$script:waitingSince = Get-Date
$script:lastTick = Get-Date
$script:shownColor = ''

function Update-Tray {
    $now = Get-Date
    # 확인 간격이 크게 벌어졌으면 PC가 절전이었던 것이다.
    if ($now - $script:lastTick -gt [TimeSpan]::FromMinutes(3)) { $script:waitingSince = $now }
    $script:lastTick = $now
    try { $state = Get-SyncState $now $script:waitingSince } catch { return }
    $tray.Icon = $icons[$state.Color]
    $tray.Text = "동아리실: $($state.Text)"
    $statusItem.Text = $state.Text
    if ($state.Color -eq 'Red' -and $script:shownColor -ne 'Red') {
        $tray.ShowBalloonTip(10000, "동아리실: $($state.Text)", $state.Detail, 'Warning')
    }
    $script:shownColor = $state.Color
}

$timer = New-Object Windows.Forms.Timer
$timer.Interval = 30000
$timer.add_Tick({ Update-Tray })
$timer.Start()
Update-Tray
try { [Windows.Forms.Application]::Run() }
finally {
    $tray.Visible = $false
    $tray.Dispose()
    $mutex.ReleaseMutex()
}
