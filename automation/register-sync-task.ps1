# 네이버 동기화를 Windows 작업 스케줄러에 등록한다.
# 1분마다 깨어나 서버에 '지금 동기화' 요청(시트 메뉴)이 있는지 묻고, 요청이 있거나 지난 동기화에서 10분이 지났을 때만
# 크롬을 열어 동기화한다(--if-due). 요청 확인은 크롬 없이 몇 초면 끝난다.
# 지금 로그인한 사용자로, 그 사용자가 로그인해 있을 때만 실행한다(네이버 로그인 정보가 이 사용자 폴더에 있다).
#   powershell -ExecutionPolicy Bypass -File automation\register-sync-task.ps1
#   powershell -ExecutionPolicy Bypass -File automation\register-sync-task.ps1 -Remove
param(
    [int]$Minutes = 1,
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

# node를 바로 실행하면 1분마다 검은 창이 뜨므로, wscript로 창 없이 실행한다.
$launcher = Join-Path $root 'automation\run-hidden.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //Nologo `"$launcher`" `"$node`" `"$script`" --if-due" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddHours(7) -RepetitionInterval (New-TimeSpan -Minutes $Minutes)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 8)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Description '1분마다 시트의 동기화 요청을 확인하고, 요청이 있거나 10분이 지나면 네이버 동아리실 예약을 시트에 맞춘다.' -Force | Out-Null

Write-Host "등록했어요: $taskName ($Minutes 분마다 확인, 요청이 있거나 10분이 지나면 동기화)"
Write-Host "실행 기록: $root\outputs\naver-club-sync.log"
