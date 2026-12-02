$ErrorActionPreference='Stop'
$tokens=$null
$parseErrors=$null
$target=Join-Path $PSScriptRoot 'install-native.ps1'
[System.Management.Automation.Language.Parser]::ParseFile($target,[ref]$tokens,[ref]$parseErrors) | Out-Null
if ($parseErrors.Count -gt 0) { $parseErrors | ForEach-Object { Write-Error $_.Message }; exit 1 }
Write-Output 'PowerShell task-management script parses successfully; no task was registered.'
