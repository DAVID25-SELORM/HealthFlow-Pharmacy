#Requires -RunAsAdministrator
param(
  [string]$InstallRoot = 'C:\HealthFlowLocal',
  [string]$NssmPath = '',
  [string]$NodePath = '',
  [string]$LanHostname = $env:COMPUTERNAME,
  [string]$LanIp = '',
  [switch]$InstallDependencies,
  [switch]$OfflineOnly,
  [switch]$SkipCopy
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sourceServerDir = Split-Path -Parent $scriptDir
$sourceRepoRoot = Split-Path -Parent $sourceServerDir
$installServerDir = Join-Path $InstallRoot 'local-branch-server'
$logsDir = Join-Path $InstallRoot 'logs'
$dataDir = Join-Path $InstallRoot 'data'
$nssmInstallDir = Join-Path $InstallRoot 'nssm'
$shortcutPath = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'HealthFlow Offline POS.url'

$services = @(
  @{
    Name = 'HealthFlowOfflineServer'
    DisplayName = 'HealthFlow Offline Server'
    Description = 'Runs the HealthFlow Offline POS, local API, SQLite store, and sync worker.'
    Script = 'src/server.js'
    Stdout = 'offline-server.log'
    Stderr = 'offline-server-error.log'
  }
)

function Resolve-CommandPath {
  param(
    [string]$CommandName,
    [string]$ProvidedPath,
    [string[]]$CandidatePaths = @()
  )

  if ($ProvidedPath) {
    $resolved = Resolve-Path -LiteralPath $ProvidedPath -ErrorAction SilentlyContinue
    if ($resolved) { return $resolved.Path }
    throw "$CommandName was not found at: $ProvidedPath"
  }

  $command = Get-Command $CommandName -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }

  foreach ($candidate in $CandidatePaths) {
    $resolved = Resolve-Path -LiteralPath $candidate -ErrorAction SilentlyContinue
    if ($resolved) { return $resolved.Path }
  }

  throw "$CommandName was not found. Install it or pass its full path to this script."
}

function Ensure-Nssm {
  $candidatePaths = @(
    (Join-Path $sourceServerDir 'deployment\windows\nssm\win64\nssm.exe'),
    (Join-Path $sourceServerDir 'deployment\windows\nssm\nssm.exe'),
    (Join-Path $nssmInstallDir 'nssm.exe'),
    (Join-Path $scriptDir 'nssm.exe'),
    (Join-Path $sourceRepoRoot 'tools\nssm\nssm.exe'),
    (Join-Path $sourceRepoRoot 'tools\nssm\win64\nssm.exe'),
    'C:\nssm\win64\nssm.exe',
    'C:\nssm\nssm.exe',
    'C:\Program Files\nssm\nssm.exe',
    'C:\ProgramData\chocolatey\bin\nssm.exe'
  )

  $installedNssm = Join-Path $nssmInstallDir 'nssm.exe'
  try {
    $resolved = Resolve-CommandPath -CommandName 'nssm.exe' -ProvidedPath $NssmPath -CandidatePaths $candidatePaths
    New-Item -ItemType Directory -Force -Path $nssmInstallDir | Out-Null
    # The running service IS the installed copy of nssm.exe, so Windows will not let it be overwritten.
    # If the installed copy is already identical there is nothing to copy.
    if ((Test-Path -LiteralPath $installedNssm) -and
        ((Get-FileHash -LiteralPath $resolved -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $installedNssm -Algorithm SHA256).Hash)) {
      return $installedNssm
    }
    try {
      Copy-Item -LiteralPath $resolved -Destination $installedNssm -Force -ErrorAction Stop
    } catch {
      # Most likely the previous service still holds the file: stop it and try once more.
      Stop-Service -Name 'HealthFlowOfflineServer' -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 3
      Copy-Item -LiteralPath $resolved -Destination $installedNssm -Force -ErrorAction Stop
    }
    return $installedNssm
  } catch {
    if ($OfflineOnly) {
      throw "NSSM could not be prepared: $($_.Exception.Message) The installer must contain deployment\windows\nssm\win64\nssm.exe, and nothing else may be using $installedNssm."
    }

    Write-Warning 'Bundled NSSM was not found. Downloading NSSM 2.24...'
    New-Item -ItemType Directory -Force -Path $nssmInstallDir | Out-Null
    $zipPath = Join-Path $env:TEMP 'nssm-2.24.zip'
    $extractPath = Join-Path $env:TEMP 'nssm-2.24'
    Invoke-WebRequest -Uri 'https://nssm.cc/release/nssm-2.24.zip' -OutFile $zipPath -UseBasicParsing
    if (Test-Path -LiteralPath $extractPath) {
      Remove-Item -LiteralPath $extractPath -Recurse -Force
    }
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractPath -Force
    $downloadedNssm = Join-Path $extractPath 'nssm-2.24\win64\nssm.exe'
    if (-not (Test-Path -LiteralPath $downloadedNssm)) {
      throw 'NSSM download completed, but win64\nssm.exe was not found in the archive.'
    }
    Copy-Item -LiteralPath $downloadedNssm -Destination (Join-Path $nssmInstallDir 'nssm.exe') -Force
    return (Join-Path $nssmInstallDir 'nssm.exe')
  }
}

function Copy-BranchServer {
  $ensureEnv = {
    $targetEnv = Join-Path $installServerDir '.env'
    if (-not (Test-Path -LiteralPath $targetEnv)) {
      $sourceEnv = Join-Path $sourceServerDir '.env'
      $sourceEnvExample = Join-Path $sourceServerDir '.env.example'
      if (Test-Path -LiteralPath $sourceEnv) {
        Copy-Item -LiteralPath $sourceEnv -Destination $targetEnv -Force
        Write-Host 'Copied .env from source folder.'
      } elseif (Test-Path -LiteralPath $sourceEnvExample) {
        Copy-Item -LiteralPath $sourceEnvExample -Destination $targetEnv -Force
        Write-Warning 'Created .env from .env.example. Edit it before relying on this server.'
      }
    } else {
      Write-Host 'Existing .env preserved.'
    }
  }

  if ($SkipCopy) {
    Write-Host "Skipping file copy. Using existing install folder: $installServerDir"
    & $ensureEnv
    return
  }

  $sourceResolved = (Resolve-Path -LiteralPath $sourceServerDir).Path.TrimEnd('\')
  $targetResolved = $installServerDir.TrimEnd('\')

  New-Item -ItemType Directory -Force -Path $installServerDir | Out-Null

  if ($sourceResolved -ieq $targetResolved) {
    Write-Host "Source already matches install folder: $installServerDir"
    & $ensureEnv
    return
  }

  $excluded = @('data', 'logs', '.env')
  Get-ChildItem -LiteralPath $sourceServerDir -Force |
    Where-Object { $_.Name -notin $excluded } |
    ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination $installServerDir -Recurse -Force
    }

  & $ensureEnv
}

function Install-DependenciesIfNeeded {
  $nodeModules = Join-Path $installServerDir 'node_modules'
  if ((Test-Path -LiteralPath $nodeModules) -and -not $InstallDependencies) {
    Write-Host 'node_modules already exists. Skipping npm install.'
    return
  }

  if ($OfflineOnly) {
    throw 'Production dependencies are not bundled with this installer. Rebuild the HealthFlow installer so node_modules is included before handover.'
  }

  $npmPath = Resolve-CommandPath -CommandName 'npm.cmd' -ProvidedPath ''
  Push-Location $installServerDir
  try {
    Write-Host 'Installing local branch server dependencies...'
    & $npmPath install --omit=dev
    if ($LASTEXITCODE -ne 0) {
      throw "npm install failed with exit code $LASTEXITCODE."
    }
  } finally {
    Pop-Location
  }
}

function Get-EnvValue {
  param([string]$Name)
  $envPath = Join-Path $installServerDir '.env'
  if (-not (Test-Path -LiteralPath $envPath)) { return '' }
  $match = Get-Content -LiteralPath $envPath |
    Where-Object { $_ -match "^\s*$([regex]::Escape($Name))\s*=" } |
    Select-Object -First 1
  if (-not $match) { return '' }
  return ($match -split '=', 2)[1].Trim()
}

function Set-EnvValue {
  param([string]$Name, [string]$Value)
  $envPath = Join-Path $installServerDir '.env'
  $content = Get-Content -LiteralPath $envPath -Raw
  $line = "$Name=$Value"
  if ($content -match "(?m)^$([regex]::Escape($Name))=.*$") {
    $content = [regex]::Replace($content, "(?m)^$([regex]::Escape($Name))=.*$", $line)
  } else {
    $content = $content.TrimEnd() + "`r`n$line`r`n"
  }
  Set-Content -LiteralPath $envPath -Value $content -Encoding UTF8
}

function Initialize-BootstrapConfiguration {
  $branchToken = Get-EnvValue -Name 'BRANCH_SERVER_TOKEN'
  if (-not $branchToken -or $branchToken -match 'change[-_ ]?(me|this)|placeholder|your[-_ ]') {
    # RandomNumberGenerator.Fill does not exist in Windows PowerShell 5.1; Create().GetBytes works everywhere.
    $bytes = New-Object byte[] 32
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($bytes) } finally { $generator.Dispose() }
    Set-EnvValue -Name 'BRANCH_SERVER_TOKEN' -Value ([Convert]::ToBase64String($bytes))
    Write-Host 'Generated a secure local branch server token.'
  }
  foreach ($name in @('ORGANIZATION_ID', 'BRANCH_ID', 'BRANCH_SYNC_TOKEN', 'SUPABASE_URL', 'SUPABASE_SYNC_KEY')) {
    $value = Get-EnvValue -Name $name
    if ($value -match 'change[-_ ]?(me|this)|placeholder|your[-_ ]') {
      Set-EnvValue -Name $name -Value ''
    }
  }
  # An old install can keep the public CLAIM-it bridge switched on without what it now needs, and the server then
  # refuses to start. Switch it off; it never turns the bridge on.
  if ((Get-EnvValue -Name 'CLAIM_BRIDGE_ENABLED') -match '^(1|true|yes|on)$') {
    $bridgeToken = Get-EnvValue -Name 'CLAIM_BRIDGE_TOKEN'
    if ($bridgeToken.Length -lt 32 -or $bridgeToken -match 'change[-_ ]?(me|this)|placeholder' -or -not (Get-EnvValue -Name 'CLAIMIT_UPSTREAM_BASE_URL')) {
      Set-EnvValue -Name 'CLAIM_BRIDGE_ENABLED' -Value 'false'
      Write-Warning 'The CLAIM-it bridge was switched on without a strong key or address, so it has been switched off.'
    }
  }
}

# The public key that updates must be signed with belongs to the product, not to one PC, and an existing .env is
# kept on a reinstall. Refresh just that value from the settings file shipped with this installer, so a key change
# reaches PCs that are reinstalled instead of leaving them silently rejecting every update.
function Sync-UpdateTrustKey {
  $shippedEnv = Join-Path $installServerDir '.env.example'
  if (-not (Test-Path -LiteralPath $shippedEnv)) { return }
  $line = Get-Content -LiteralPath $shippedEnv |
    Where-Object { $_ -match '^\s*HEALTHFLOW_UPDATE_PUBLIC_KEY\s*=' } |
    Select-Object -First 1
  if (-not $line) { return }
  $shipped = ($line -split '=', 2)[1].Trim()
  if ($shipped -and (Get-EnvValue -Name 'HEALTHFLOW_UPDATE_PUBLIC_KEY') -ne $shipped) {
    Set-EnvValue -Name 'HEALTHFLOW_UPDATE_PUBLIC_KEY' -Value $shipped
    Write-Host 'Updated the trusted update-signing key to the one shipped with this installer.'
  }
}

function Assert-ProductionConfiguration {
  $cloudValues = @(
    'ORGANIZATION_ID',
    'BRANCH_ID',
    'BRANCH_SYNC_TOKEN',
    'SUPABASE_URL',
    'SUPABASE_SYNC_KEY'
  )
  $missing = @()
  foreach ($name in $cloudValues) {
    $value = Get-EnvValue -Name $name
    if (-not $value -or $value -match 'change[-_ ]?(me|this)|placeholder|your[-_ ]') {
      $missing += $name
    }
  }
  if ($missing.Count -gt 0) {
    Write-Warning "Cloud synchronization is not configured yet: $($missing -join ', '). Complete Branch Sync Setup after installation."
  }
}

function Assert-NodeVersion {
  param([string]$Node)
  $rawVersion = (& $Node --version)
  if ($LASTEXITCODE -ne 0 -or $rawVersion -notmatch '^v(\d+)\.') {
    throw 'Unable to determine the installed Node.js version.'
  }
  if ([int]$Matches[1] -lt 20) {
    throw "HealthFlow requires Node.js 20 or newer. Found $rawVersion."
  }
  Write-Host "Node.js runtime: $rawVersion"
}

function Stop-ExistingServer {
  # Running the installer again over a working install: the old server is still running and Windows will not let
  # its files (node.exe, the SQLite native module, nssm.exe) be overwritten, so stop it before anything is copied.
  # A fresh install has no service and nothing to stop.
  $existingService = Get-Service -Name 'HealthFlowOfflineServer' -ErrorAction SilentlyContinue
  if ($existingService -and $existingService.Status -ne 'Stopped') {
    Write-Host 'Stopping the running HealthFlow Offline Server so its files can be updated...'
    Stop-Service -Name 'HealthFlowOfflineServer' -Force -ErrorAction SilentlyContinue
    try { $existingService.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30)) } catch { }
  }
  # Anything still running from the install folder (for example a server process left behind) also holds files.
  $installPrefix = $installServerDir.TrimEnd('\') + '\'
  Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installPrefix, [System.StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}

# OFFLINE-SEC-001: the install folder holds the patient database, its backups and the server's secret settings
# (.env). Windows' default for a new folder on C:\ lets every account on the computer read it. Limit it to
# administrators and the service itself (which runs as SYSTEM). Well-known account numbers (SIDs) are used so this
# works on any Windows language. A problem here is reported but never stops an install or an update.
function Protect-InstallFolder {
  param([switch]$ResetChildren)
  try {
    $full = [System.IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
    # Never touch a drive root or a short top-level path by mistake.
    if (-not $full -or $full.Length -lt 4 -or $full -eq [System.IO.Path]::GetPathRoot($full).TrimEnd('\')) {
      Write-Warning "Not restricting '$InstallRoot': it is not a dedicated HealthFlow folder."
      return
    }
    & icacls.exe $full /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls exited with code $LASTEXITCODE" }
    if ($ResetChildren) {
      # Files that were already there (an upgrade) take the folder's rules instead of the old open ones.
      Get-ChildItem -LiteralPath $full -Force -ErrorAction SilentlyContinue | ForEach-Object {
        & icacls.exe $_.FullName /reset /T /C /Q | Out-Null
      }
      Write-Host 'Restricted the HealthFlow folder to administrators and the HealthFlow service.'
    }
  } catch {
    Write-Warning "Could not restrict access to $InstallRoot ($($_.Exception.Message)). Run this in an administrator window: icacls `"$InstallRoot`" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F"
  }
}

function Remove-OldStartupTasks {
  $taskNames = @('HealthFlow Branch Server', 'HealthFlow Branch Sync Worker')
  foreach ($taskName in $taskNames) {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task) {
      Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
      Write-Host "Removed old scheduled task: $taskName"
    }
  }
}

function Remove-NssmServiceIfExists {
  param([string]$ServiceName, [string]$Nssm)

  $existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if (-not $existing) { return }

  Write-Host "Removing existing service: $ServiceName"
  & $Nssm stop $ServiceName | Out-Null
  Start-Sleep -Seconds 2
  & $Nssm remove $ServiceName confirm | Out-Null
}

function Remove-LegacyServices {
  param([string]$Nssm)

  foreach ($serviceName in @('HealthFlowBranchServer', 'HealthFlowBranchSyncWorker')) {
    Remove-NssmServiceIfExists -ServiceName $serviceName -Nssm $Nssm
  }
}

function Install-NssmService {
  param(
    [hashtable]$Service,
    [string]$Nssm,
    [string]$Node
  )

  $stdoutPath = Join-Path $logsDir $Service.Stdout
  $stderrPath = Join-Path $logsDir $Service.Stderr
  $sqlitePath = Join-Path $dataDir 'healthflow-branch.sqlite'

  Remove-NssmServiceIfExists -ServiceName $Service.Name -Nssm $Nssm

  Write-Host "Installing service: $($Service.DisplayName)"
  & $Nssm install $Service.Name $Node $Service.Script | Out-Null
  & $Nssm set $Service.Name DisplayName $Service.DisplayName | Out-Null
  & $Nssm set $Service.Name Description $Service.Description | Out-Null
  & $Nssm set $Service.Name AppDirectory $installServerDir | Out-Null
  # ✅ SQLITE CORRUPTION FIX START
  & $Nssm set $Service.Name AppEnvironmentExtra NODE_ENV=production "HEALTHFLOW_DB_PATH=$sqlitePath" "SQLITE_PATH=$sqlitePath" | Out-Null
  # ✅ SQLITE CORRUPTION FIX END
  & $Nssm set $Service.Name AppStdout $stdoutPath | Out-Null
  & $Nssm set $Service.Name AppStderr $stderrPath | Out-Null
  & $Nssm set $Service.Name AppRotateFiles 1 | Out-Null
  & $Nssm set $Service.Name AppRotateOnline 1 | Out-Null
  & $Nssm set $Service.Name AppRotateSeconds 86400 | Out-Null
  & $Nssm set $Service.Name AppRotateBytes 10485760 | Out-Null
  & $Nssm set $Service.Name AppExit Default Restart | Out-Null
  & $Nssm set $Service.Name AppThrottle 1500 | Out-Null
  & $Nssm set $Service.Name Start SERVICE_AUTO_START | Out-Null
  & sc.exe failure $Service.Name reset= 86400 actions= restart/60000/restart/60000/restart/60000 | Out-Null
  & sc.exe failureflag $Service.Name 1 | Out-Null
  & $Nssm start $Service.Name | Out-Null
}

function Create-DesktopShortcut {
  param([string]$ServerUrl)
  $shortcutContent = @"
[InternetShortcut]
URL=$ServerUrl
IconFile=%SystemRoot%\System32\SHELL32.dll
IconIndex=220
"@
  Set-Content -LiteralPath $shortcutPath -Value $shortcutContent -Encoding ASCII
  Write-Host "Created desktop shortcut: $shortcutPath"
}

function Show-ServerStartupProblem {
  # Called when the health check never passed. Says what the service is doing and shows the end of the
  # server's own error log, so the cause is on screen instead of in a file nobody opens.
  # It must never hide the real error, so anything that goes wrong in here is only reported.
  try {
    Write-Host ''
    Write-Host '--- Why HealthFlow Offline did not start ---' -ForegroundColor Yellow
    $serverService = Get-Service -Name 'HealthFlowOfflineServer' -ErrorAction SilentlyContinue
    Write-Host ('Service status: ' + $(if ($serverService) { $serverService.Status } else { 'not installed' }))
    foreach ($logName in @('offline-server-error.log', 'offline-server.log')) {
      $logPath = Join-Path $logsDir $logName
      if (-not (Test-Path -LiteralPath $logPath)) { continue }
      $logLines = @(Get-Content -LiteralPath $logPath -Tail 40 -Encoding UTF8 -ErrorAction Stop | Where-Object { $_ -and $_.Trim() })
      if ($logLines.Count -eq 0) { continue }
      Write-Host "Last lines of ${logPath}:"
      foreach ($logLine in ($logLines | Select-Object -Last 15)) {
        # Never print a secret: hide the value of any TOKEN, SECRET, KEY, PASSWORD or PASSPHRASE setting.
        Write-Host ('  ' + ($logLine -replace '(?i)((?:token|secret|key|password|passphrase)\w*\s*[=:]\s*)\S+', '$1<hidden>'))
      }
      Write-Host "Full log: $logPath"
      return
    }
    Write-Host "No server log lines were found in $logsDir."
  } catch {
    Write-Host "Could not read the server log: $($_.Exception.Message)"
  }
}

$nssm = Ensure-Nssm
$node = Resolve-CommandPath -CommandName 'node.exe' -ProvidedPath $NodePath
Assert-NodeVersion -Node $node
Stop-ExistingServer

New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
Protect-InstallFolder

Copy-BranchServer
Initialize-BootstrapConfiguration
Sync-UpdateTrustKey
Protect-InstallFolder -ResetChildren
Assert-ProductionConfiguration
Install-DependenciesIfNeeded

$tlsProvisioner = Join-Path $installServerDir 'scripts\provision-facility-tls.ps1'
if (-not (Test-Path -LiteralPath $tlsProvisioner)) {
  throw "TLS provisioner not found: $tlsProvisioner"
}
Write-Host 'Provisioning facility TLS certificate and workstation enrollment bundle...'
# Pass -LanIp only when one was given. Windows PowerShell 5.1 drops an empty string argument when it
# starts powershell.exe, which leaves "-LanIp" with no value and stops the install.
$tlsArguments = @(
  '-NoProfile', '-ExecutionPolicy', 'Bypass',
  '-File', $tlsProvisioner,
  '-InstallRoot', $InstallRoot,
  '-LanHostname', $LanHostname
)
if ($LanIp) {
  $tlsArguments += @('-LanIp', $LanIp)
}
& powershell @tlsArguments
if ($LASTEXITCODE -ne 0) {
  throw "Facility TLS provisioning failed with exit code $LASTEXITCODE."
}

$frontendIndex = Join-Path $installServerDir 'public\index.html'
if (-not (Test-Path -LiteralPath $frontendIndex)) {
  Write-Warning "Offline POS bundle not found at $frontendIndex. Run npm.cmd run build:offline from the repo root before handover."
}

Remove-OldStartupTasks
Remove-LegacyServices -Nssm $nssm

foreach ($service in $services) {
  Install-NssmService -Service $service -Nssm $nssm -Node $node
}

$serverUrl = "https://$($LanHostname.ToLowerInvariant()):4780"
Create-DesktopShortcut -ServerUrl $serverUrl

$firewallName = 'HealthFlow Offline Server HTTPS'
Remove-NetFirewallRule -DisplayName $firewallName -ErrorAction SilentlyContinue
New-NetFirewallRule `
  -DisplayName $firewallName `
  -Direction Inbound `
  -Action Allow `
  -Protocol TCP `
  -LocalPort 4780 `
  -Profile Domain,Private | Out-Null
# Windows turns other computers away on a network marked Public. Say so; changing it is the owner's decision.
foreach ($network in @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object NetworkCategory -eq 'Public')) {
  Write-Warning "The network '$($network.Name)' is set to Public, so other computers cannot connect to this server. If it is the pharmacy's own network, set it to Private in Windows Settings."
}

$renewalTaskName = 'HealthFlow TLS Certificate Renewal'
$renewalArgument = "-NoProfile -ExecutionPolicy Bypass -File `"$tlsProvisioner`" -InstallRoot `"$InstallRoot`" -LanHostname `"$LanHostname`""
if ($LanIp) {
  $renewalArgument += " -LanIp `"$LanIp`""
}
$renewalAction = New-ScheduledTaskAction `
  -Execute 'powershell.exe' `
  -Argument $renewalArgument
$renewalTrigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At 3am
$renewalPrincipal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask `
  -TaskName $renewalTaskName `
  -Action $renewalAction `
  -Trigger $renewalTrigger `
  -Principal $renewalPrincipal `
  -Description 'Renews the HealthFlow facility TLS certificate before expiry.' `
  -Force | Out-Null

$healthScript = Join-Path $installServerDir 'scripts\health-check.ps1'
Write-Host 'Waiting for the installed service to become healthy...'
$healthPassed = $false
for ($attempt = 1; $attempt -le 15; $attempt += 1) {
  Start-Sleep -Seconds 2
  $healthOutput = & powershell -NoProfile -ExecutionPolicy Bypass -File $healthScript -InstallRoot $InstallRoot -BaseUrl $serverUrl
  if ($LASTEXITCODE -eq 0) {
    $healthPassed = $true
    break
  }
}
# Show only the last health check, not one block per attempt.
if ($healthOutput) {
  foreach ($healthLine in $healthOutput) { Write-Host $healthLine }
}
if (-not $healthPassed) {
  Show-ServerStartupProblem
  throw 'HealthFlow service installation completed, but production health checks did not pass.'
}

$workstationInstaller = Join-Path $InstallRoot 'workstation-enrollment\install-workstation-trust.ps1'
if (-not (Test-Path -LiteralPath $workstationInstaller)) {
  throw "Workstation trust installer not found: $workstationInstaller"
}
Write-Host 'Enrolling the branch server computer as the first authorized workstation...'
& powershell -NoProfile -ExecutionPolicy Bypass -File $workstationInstaller `
  -BundleRoot (Join-Path $InstallRoot 'workstation-enrollment')
if ($LASTEXITCODE -ne 0) {
  throw "Server workstation enrollment failed with exit code $LASTEXITCODE."
}

Write-Host ''
Write-Host 'HealthFlow Offline Branch Server service installed.'
Write-Host "Install folder: $installServerDir"
Write-Host "Logs folder:    $logsDir"
Write-Host "Data folder:    $dataDir"
Write-Host "NSSM path:      $nssm"
Write-Host 'Desktop link:   HealthFlow Offline POS'
Write-Host "HTTPS URL:      $serverUrl"
Write-Host "Enroll bundle:  $(Join-Path $InstallRoot 'HealthFlow-Connect-This-Computer.zip')"
Write-Host ''
Write-Host 'Production health checks passed.'
