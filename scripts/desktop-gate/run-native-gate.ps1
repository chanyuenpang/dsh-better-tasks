#requires -Version 7.0
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$RunDirectory,
  [Parameter(Mandatory)][ValidateRange(1,65535)][int]$ProductionPort,
  [switch]$AuthorizeSameValueProtocolRegistration,
  [ValidateRange(30,300)][int]$TimeoutSeconds=120
)
$ErrorActionPreference='Stop'
if (!$AuthorizeSameValueProtocolRegistration) { throw 'Not launched. Requires explicit authorization for the packaged app to re-register the same dsh: values.' }
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run as the ordinary Windows user, not elevated.' }
$run=(Resolve-Path -LiteralPath $RunDirectory).Path
$runRoot=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../.local/desktop-gate/runs')).Path
if ((Split-Path -Parent $run) -ine $runRoot -or (Split-Path -Leaf $run) -cnotmatch '^run-\d{8}T\d{6}Z-[a-f0-9]{6}$') { throw 'Use a freshly prepared fixture in native-gate/runs.' }
foreach ($item in '.', 'home','home/profiles','home/profiles/desktop','home/profiles/desktop/node_modules','workspace','os-home','os-home/AppData','os-home/AppData/Local','os-home/AppData/Roaming','tmp','agents') {
  if (((Get-Item -LiteralPath (Join-Path $run $item)).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Fixture path is a reparse point: $item" }
}
$userData=Join-Path $run 'electron-user-data'
foreach ($name in 'electron-user-data','registry-before.json','registry-after.json','result.json','native.private.log','browser-result.json','process.json') {
  if (Test-Path -LiteralPath (Join-Path $run $name)) { throw 'Refusing reused native fixture; prepare a fresh run directory.' }
}
$prepared=Get-Content -LiteralPath (Join-Path $run 'prepared.json') -Raw | ConvertFrom-Json
$profile=Join-Path $run 'home/profiles/desktop'
if ($prepared.kind -cne 'profile' -or $env:DSH_PROFILE -cne 'desktop') { throw 'Expected a Desktop profile fixture.' }
foreach ($name in 'package.json','pnpm-workspace.yaml','pnpm-lock.yaml','cordis.patch.yml') {
  if ((Get-FileHash -LiteralPath (Join-Path $env:DSH_PROFILE_DIR $name) -Algorithm SHA256).Hash -ine $prepared.sourceHashes.$name) { throw "Live composition changed: $name" }
}
$source=Get-Content -Raw -LiteralPath (Join-Path $env:DSH_PROFILE_DIR 'package.json') | ConvertFrom-Json
$expectedBundles=@($source.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-cindy-host' })
if ($expectedBundles -notcontains '@veewo/dsh-better-tasks') { $expectedBundles+='@veewo/dsh-better-tasks' }
$manifest=Get-Content -LiteralPath (Join-Path $profile 'package.json') -Raw | ConvertFrom-Json
if (($manifest.dsh.profile.bundles -join '|') -cne ($expectedBundles -join '|')) { throw 'Bundle selection changed.' }
if ($manifest.dsh.profile.bundles -contains 'dsh-cindy-host' -or (Get-Content -Raw (Join-Path $profile 'cordis.patch.yml')) -notmatch '^- id: dsh-cindy-host\s+disabled: true') { throw 'Cindy must remain disabled.' }
foreach ($name in 'package.json','pnpm-workspace.yaml','pnpm-lock.yaml','cordis.patch.yml') {
  if ((Get-FileHash -LiteralPath (Join-Path $profile $name) -Algorithm SHA256).Hash -ine $prepared.configHashes.$name) { throw "Fixture config changed: $name" }
}
# No old files, links or credentials are admitted into any state root; only the prepared Desktop package directory exists under home.
foreach ($name in 'workspace','os-home/AppData/Local','os-home/AppData/Roaming','tmp','agents') {
  if (@(Get-ChildItem -Force -LiteralPath (Join-Path $run $name)).Count -gt 0) { throw "Fixture state is not fresh: $name" }
}
if ((@(Get-ChildItem -Force -LiteralPath (Join-Path $run 'home')).Name -join '|') -cne 'profiles' -or
    (@(Get-ChildItem -Force -LiteralPath (Join-Path $run 'home/profiles')).Name -join '|') -cne 'desktop') { throw 'Unexpected DSH home state.' }
$install=Split-Path -Parent $env:DSH_NODE_EXECUTABLE
$exe=Join-Path $install 'DeepSeek Harness.exe'
$node=Join-Path $install 'resources/runtime/primary-runtime/dependencies/node/bin/node.exe'
$pin=[ordered]@{
  'DeepSeek Harness.exe'='4223910850626B0D523D61D3196FF5404FE232597E6BC29E1E44FCA19CE0F96E'
  'resources/app.asar'='715C9F5238F0A22F374506F3C529EFB6F5085119703E8A7ACC47E1982F58F80E'
  'resources/app-update.yml'='097fdfcfd2f51cf0b49f4827f43267754964a639a32b26cbd9ae612eb44fbb13'
}
function Verify-Carrier { foreach ($name in $pin.Keys) {
  if ((Get-FileHash -LiteralPath (Join-Path $install $name) -Algorithm SHA256).Hash -ine $pin[$name]) { throw "Official carrier drift: $name" }
} }
Verify-Carrier
$sig=Get-AuthenticodeSignature -LiteralPath $exe
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike '*CN="Hangzhou DeepSeek Artificial Intelligence Co., Ltd."*') { throw 'Unexpected carrier signature.' }
function Read-Key([Microsoft.Win32.RegistryKey]$root,[string]$path) {
  $k=$root.OpenSubKey($path,$false)
  if ($null -eq $k) { return [ordered]@{exists=$false;values=@();children=@()} }
  try {
    $values=@(foreach($n in ($k.GetValueNames() | Sort-Object -CaseSensitive)) {
      [ordered]@{name=$n;kind=$k.GetValueKind($n).ToString();data=$k.GetValue($n,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}
    })
    $children=@(foreach($n in ($k.GetSubKeyNames() | Sort-Object -CaseSensitive)) { [ordered]@{name=$n;key=(Read-Key $root "$path\$n")} })
    return [ordered]@{exists=$true;values=$values;children=$children}
  } finally { $k.Dispose() }
}
function Protocol-Snapshot {
  [ordered]@{
    currentUser=(Read-Key ([Microsoft.Win32.Registry]::CurrentUser) 'Software\Classes\dsh')
    localMachine=(Read-Key ([Microsoft.Win32.Registry]::LocalMachine) 'Software\Classes\dsh')
    mergedClasses=(Read-Key ([Microsoft.Win32.Registry]::ClassesRoot) 'dsh')
    userChoice=(Read-Key ([Microsoft.Win32.Registry]::CurrentUser) 'Software\Microsoft\Windows\Shell\Associations\UrlAssociations\dsh\UserChoice')
  }
}
function Verify-Handler($snap) {
  if ($snap.userChoice.exists -or $snap.localMachine.exists) { throw 'Unexpected Windows handler override; stop.' }
  $want='"'+$exe+'" "%1"'
  foreach($key in $snap.currentUser,$snap.mergedClasses) {
    if (!$key.exists) { throw 'dsh: protocol is not already registered.' }
    $description=@($key.values | Where-Object name -CEQ '')
    $flag=@($key.values | Where-Object name -CEQ 'URL Protocol')
    $shellKey=@($key.children | Where-Object name -CEQ 'shell')[0].key
    $openKey=@($shellKey.children | Where-Object name -CEQ 'open')[0].key
    $command=@($openKey.children | Where-Object name -CEQ 'command')[0].key
    $value=@($command.values | Where-Object name -CEQ '')
    if ($key.values.Count -ne 2 -or $key.children.Count -ne 1 -or $description.Count -ne 1 -or $description[0].kind -cne 'String' -or $description[0].data -cne 'URL:dsh' -or
        $flag.Count -ne 1 -or $flag[0].kind -cne 'String' -or $flag[0].data -cne '' -or
        $shellKey.values.Count -ne 0 -or $shellKey.children.Count -ne 1 -or $openKey.values.Count -ne 0 -or $openKey.children.Count -ne 1 -or
        $command.values.Count -ne 1 -or $command.children.Count -ne 0 -or $value.Count -ne 1 -or $value[0].kind -cne 'String' -or $value[0].data -cne $want) { throw 'dsh: registry tree does not match known official registration.' }
  }
}
function Save-Json($object,[string]$name) { $object | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath (Join-Path $run $name) -Encoding utf8 }
$pre=Protocol-Snapshot
Save-Json $pre 'registry-before.json'
Verify-Handler $pre
$preCompact=$pre | ConvertTo-Json -Depth 32 -Compress
$live=@(Get-NetTCPConnection -State Listen -LocalPort $ProductionPort -ErrorAction Stop | Sort-Object LocalAddress | ForEach-Object {
  [ordered]@{address=$_.LocalAddress;pid=$_.OwningProcess;startUtc=(Get-Process -Id $_.OwningProcess).StartTime.ToUniversalTime().ToString('o')}
})
$scrub=[ordered]@{}
foreach ($name in 'SystemRoot','WINDIR','SystemDrive','COMSPEC','PATHEXT') {
  $value=[Environment]::GetEnvironmentVariable($name); if ($value) { $scrub[$name]=$value }
}
$scrub.PATH="$(Split-Path $node);$env:SystemRoot\System32;$env:SystemRoot"
$scrub.HOME=Join-Path $run 'os-home'
$scrub.USERPROFILE=$scrub.HOME
$scrub.HOMEDRIVE=[IO.Path]::GetPathRoot($scrub.HOME).TrimEnd('\')
$scrub.HOMEPATH=$scrub.HOME.Substring($scrub.HOMEDRIVE.Length)
$scrub.LOCALAPPDATA=Join-Path $scrub.HOME 'AppData/Local'
$scrub.APPDATA=Join-Path $scrub.HOME 'AppData/Roaming'
$scrub.TEMP=Join-Path $run 'tmp'
$scrub.TMP=$scrub.TEMP
$scrub.DSH_HOME=Join-Path $run 'home'
$scrub.DSH_AGENTS_HOME=Join-Path $run 'agents'
$scrub.DSH_TELEMETRY_DISABLED='1'
$scrub.PNPM_HOME=Join-Path $scrub.LOCALAPPDATA 'pnpm'
function New-AuditStartInfo([string[]]$auditArguments) {
  $info=[Diagnostics.ProcessStartInfo]::new($node)
  $info.UseShellExecute=$false
  $info.Environment.Clear()
  foreach ($name in $scrub.Keys) { $info.Environment[$name]=[string]$scrub[$name] }
  $info.ArgumentList.Add((Join-Path $PSScriptRoot 'audit-native.mjs'))
  foreach ($argument in $auditArguments) { $info.ArgumentList.Add($argument) }
  $info.WorkingDirectory=Join-Path $run 'workspace'
  return $info
}
# Invoke only plain bundled Node with scrubbed environment for this offline digest check.
$verifier=[Diagnostics.Process]::Start((New-AuditStartInfo @('verify',$run)))
try {
  if (!$verifier.WaitForExit(15000) -or $verifier.ExitCode -ne 0) { throw 'Prepared package audit failed or timed out.' }
} finally { if (!$verifier.HasExited) { $verifier.Kill() }; $verifier.Dispose() }
$environment=[string[]]@($scrub.Keys | ForEach-Object { "$_=$($scrub[$_])" })
if ($null -eq ('OwnedDesktopJob' -as [type])) { Add-Type -LiteralPath (Join-Path $PSScriptRoot 'OwnedDesktopJob.cs') }
$owned=$null; $launchError=$null; $browserOk=$false; $cleanupOk=$false; $postOk=$false; $knownPorts=@(); $poller=$null; $hostPort=0
try {
  # Repeat immediately in case the handler changed while we ran the prechecks.
  $now=Protocol-Snapshot; Verify-Handler $now
  if (($now | ConvertTo-Json -Depth 32 -Compress) -cne $preCompact) { throw 'Registry changed during preflight.' }
  $argLine='--user-data-dir="'+$userData+'" --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --enable-logging'
  $owned=[OwnedDesktopJob]::Start($exe,$argLine,(Join-Path $run 'workspace'),(Join-Path $run 'native.private.log'),$environment)
  Save-Json ([ordered]@{pid=$owned.Pid;exe=$exe;userData=$userData;startedUtc=[DateTime]::UtcNow;productionListener=$live;target=$prepared.kind}) 'process.json'
  Write-Host 'If the isolated welcome appears, select Skip/try without account only. Do not sign in or update.'
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $portFile=Join-Path $userData 'DevToolsActivePort'
  $port=0
  while ($watch.Elapsed.TotalSeconds -lt 30 -and !$owned.RootExited) {
    if (Test-Path -LiteralPath $portFile) {
      $line=@(Get-Content -LiteralPath $portFile -ErrorAction SilentlyContinue)[0]
      if ([int]::TryParse($line,[ref]$port) -and $port -gt 0) { break }
    }
    Start-Sleep -Milliseconds 200
  }
  if (!$port -or $port -eq $ProductionPort) { throw 'No isolated DevTools port.' }
  $ownedPids=@($owned.ActivePids()); $sockets=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
  if (!$sockets.Count -or @($sockets | Where-Object { $_.LocalAddress -notin @('127.0.0.1','::1') -or $_.OwningProcess -notin $ownedPids }).Count) { throw 'DevTools listener is not exclusively loopback and owned by the test job.' }
  $knownPorts=@($port)
  $poller=[Diagnostics.Process]::Start((New-AuditStartInfo @('observe',$run,[string]$port,[string]$TimeoutSeconds)))
  $auditClock=[Diagnostics.Stopwatch]::StartNew()
  while (!$poller.WaitForExit(350) -and $auditClock.Elapsed.TotalSeconds -lt ($TimeoutSeconds+10)) {
    $pids=@($owned.ActivePids())
    $current=@(if($pids.Count) { Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object OwningProcess -In $pids })
    if (@($current | Where-Object LocalAddress -NotIn @('127.0.0.1','::1')).Count) { throw 'Unexpected non-loopback listener owned by the gate.' }
    $knownPorts=@(($knownPorts + @($current.LocalPort)) | Where-Object {$_} | Sort-Object -Unique)
    if ($hostPort -eq 0) {
      $privateLog=Get-Content -LiteralPath (Join-Path $run 'native.private.log') -Raw -ErrorAction SilentlyContinue
      if ($privateLog -match 'dsh web: http://127\.0\.0\.1:(\d+)') {
        $candidatePort=[int]$Matches[1]
        if ($candidatePort -eq $ProductionPort -or $candidatePort -eq $port) { throw 'Desktop reported a non-isolated Host port.' }
        if (@($current | Where-Object LocalPort -EQ $candidatePort).Count) { $hostPort=$candidatePort }
      }
    }
  }
  if (!$poller.HasExited) { throw 'Renderer evidence collection exceeded deadline.' }
  if (!$hostPort) { throw 'Could not independently establish the Desktop Host port belonged to the isolated job.' }
  $proof=Get-Content -LiteralPath (Join-Path $run 'browser-result.json') -Raw | ConvertFrom-Json
  $browserOk=$poller.ExitCode -eq 0 -and $proof.result -ceq 'PASS'
  if (!$browserOk) { throw 'Desktop startup evidence did not pass; inspect browser-result.json.' }
  $privateLog=Get-Content -LiteralPath (Join-Path $run 'native.private.log') -Raw
  if ($privateLog -match '(?i)startup failed|failed to import|skipping profile bundle|disabling profile plugin|unhandledrejection|fatal error') { throw 'Possible Desktop/Host startup failure in private log; inspect before deployment.' }
} catch { $launchError=$_.Exception.Message }
finally {
  try {
    if ($null -ne $poller) { if (!$poller.HasExited) { $poller.Kill() }; $poller.Dispose() }
    if ($null -ne $owned) {
      try {
        $lastIds=@($owned.ActivePids())
        $lastSockets=if ($lastIds.Count) { @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object OwningProcess -In $lastIds) } else { @() }
        $knownPorts=@(($knownPorts + @($lastSockets.LocalPort)) | Where-Object {$_} | Sort-Object -Unique)
        $unexpectedBind=@($lastSockets | Where-Object LocalAddress -NotIn @('127.0.0.1','::1'))
        $owned.Stop()
        $stopwatch=[Diagnostics.Stopwatch]::StartNew()
        while (@($owned.ActivePids()).Count -gt 0 -and $stopwatch.Elapsed.TotalSeconds -lt 10) { Start-Sleep -Milliseconds 150 }
        $cleanupOk=@($owned.ActivePids()).Count -eq 0
        if ($unexpectedBind.Count) { $launchError='Unexpected non-loopback listener owned by the gate.' }
      } finally { $owned.Dispose() }
    }
  } catch { $launchError="Owned process cleanup: $($_.Exception.Message)" }
  $after=Protocol-Snapshot
  Save-Json $after 'registry-after.json'
  $postOk=($after | ConvertTo-Json -Depth 32 -Compress) -ceq $preCompact
  $postLive=@(Get-NetTCPConnection -State Listen -LocalPort $ProductionPort -ErrorAction SilentlyContinue | Sort-Object LocalAddress | ForEach-Object {
    [ordered]@{address=$_.LocalAddress;pid=$_.OwningProcess;startUtc=(Get-Process -Id $_.OwningProcess).StartTime.ToUniversalTime().ToString('o')}
  })
  $liveOk=(ConvertTo-Json -InputObject $live -Depth 6 -Compress) -ceq (ConvertTo-Json -InputObject $postLive -Depth 6 -Compress)
  $remaining=@(if ($knownPorts.Count) { Get-NetTCPConnection -State Listen -LocalPort $knownPorts -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess })
  $carrierOk=$true; try { Verify-Carrier } catch { $carrierOk=$false }
  $passed=$browserOk -and $cleanupOk -and $postOk -and $carrierOk -and $liveOk -and !$remaining.Count -and !$launchError
  Save-Json ([ordered]@{result=$(if($passed){'PASS'}else{'FAIL'});target=$prepared.kind;protocolValuesUnchanged=$postOk;carrierUnchanged=$carrierOk;productionListenerUnchanged=$liveOk;ownedJobEmpty=$cleanupOk;observedPorts=$knownPorts;hostPort=$hostPort;remainingListeners=$remaining;browserPassed=$browserOk;error=$launchError;note='No registry restoration was attempted. Typed evidence is for separately authorized operator rollback only.'}) 'result.json'
  if (!$passed) { throw "Native gate failed; do not deploy. See $run/result.json" }
}
Write-Output "Native startup gate PASS: $run/result.json"
