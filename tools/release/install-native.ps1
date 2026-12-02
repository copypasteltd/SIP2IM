[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidateSet('Install','Start','Stop','Status','Remove')][string]$Action,
  [string]$Binary,
  [string]$DataDir,
  [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Name='SIP2IM'
)
$ErrorActionPreference='Stop'
# Current-user logon task: this executable does not implement the Windows Service protocol.
# No password is requested or stored. Remove unregisters only the task and retains all data.
$taskPath='\'
switch ($Action) {
  'Install' {
    if (!$Binary -or !$DataDir -or ![IO.Path]::IsPathRooted($Binary) -or ![IO.Path]::IsPathRooted($DataDir)) { throw 'Choose absolute binary and data paths.' }
    if ($Binary -match '["\r\n]' -or $DataDir -match '["\r\n]') { throw 'Unsupported path characters.' }
    $exe=(Get-Item -LiteralPath $Binary).FullName
    if ((Get-Item -LiteralPath $Binary).PSIsContainer) { throw 'Select an executable file.' }
    $fullData=[IO.Path]::GetFullPath($DataDir)
    if ($fullData.TrimEnd('\') -eq [IO.Path]::GetPathRoot($fullData).TrimEnd('\')) { throw 'Choose a private application data directory, not a drive root.' }
    if ((Test-Path -LiteralPath $fullData) -and ((Get-Item -LiteralPath $fullData).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Linked data directories are not supported.' }
    if (Get-ScheduledTask -TaskPath $taskPath -TaskName $Name -ErrorAction SilentlyContinue) { throw 'Task exists. Remove it explicitly before replacement.' }
    if (!(Test-Path -LiteralPath $fullData)) { New-Item -ItemType Directory -Path $fullData | Out-Null }
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent().Name
    $arguments='serve --data-dir "'+$fullData.TrimEnd('\')+'" --host 127.0.0.1 --port 47860'
    $taskAction=New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory ([IO.Path]::GetDirectoryName($exe))
    $trigger=New-ScheduledTaskTrigger -AtLogOn -User $identity
    $principal=New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
    $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $task=New-ScheduledTask -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Description 'SIP2IM Core/Web, starts at this user logon; external PostgreSQL required.'
    Register-ScheduledTask -TaskPath $taskPath -TaskName $Name -InputObject $task | Out-Null
    Write-Output 'Registered a current-user logon task, not a Windows Service. It has not been started. No password was saved.'
  }
  'Start' { Start-ScheduledTask -TaskPath $taskPath -TaskName $Name }
  'Stop' { Stop-ScheduledTask -TaskPath $taskPath -TaskName $Name }
  'Status' { Get-ScheduledTask -TaskPath $taskPath -TaskName $Name; Get-ScheduledTaskInfo -TaskPath $taskPath -TaskName $Name }
  'Remove' {
    $task=Get-ScheduledTask -TaskPath $taskPath -TaskName $Name
    if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task }
    Unregister-ScheduledTask -InputObject $task -Confirm:$false
    Write-Output 'Logon task removed. Application files and data were retained.'
  }
}
