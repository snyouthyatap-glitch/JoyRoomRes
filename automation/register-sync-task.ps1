# 네이버 동기화를 정해진 간격으로 실행하도록 Windows 작업 스케줄러에 등록한다.
# 지금 로그인한 사용자로, 그 사용자가 로그인해 있을 때만 실행한다(네이버 로그인 정보가 이 사용자 폴더에 있다).
#   powershell -ExecutionPolicy Bypass -File automation\register-sync-task.ps1
#   powershell -ExecutionPolicy Bypass -File automation\register-sync-task.ps1 -Minutes 5
#   powershell -ExecutionPolicy Bypass -File automation\register-sync-task.ps1 -Remove
param(
    [int]$Minutes = 10,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$taskName = '동아리실 네이버 동기화'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "작업을 지웠어요: $taskName"
    return
}

$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'automation\config.json'))) {
    throw 'automation\config.json이 없어요. config.example.json을 복사해 appsScriptUrl과 syncKey를 먼저 넣어 주세요.'
}
$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $root 'automation\naver-club-sync.js'

# node를 바로 실행하면 10분마다 검은 창이 뜨므로, wscript로 창 없이 실행한다.
$launcher = Join-Path $root 'automation\run-hidden.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //Nologo `"$launcher`" `"$node`" `"$script`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddHours(7) -RepetitionInterval (New-TimeSpan -Minutes $Minutes)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 8)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Description '네이버 동아리실 예약을 시트에 맞추고, 지난 예약 노쇼를 네이버에 처리한다.' -Force | Out-Null

Write-Host "등록했어요: $taskName ($Minutes 분마다)"
Write-Host "실행 기록: $root\outputs\naver-club-sync.log"
