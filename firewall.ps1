param([Parameter(Mandatory)][string]$EncodedPath, [switch]$Install)
$ErrorActionPreference = 'Stop'
$exe = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($EncodedPath))
$sha = [Security.Cryptography.SHA256]::Create()
$id = 'PM-Dock-' + [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::Unicode.GetBytes($exe.ToLowerInvariant()))).Replace('-','')
# Only the authenticated loopback proxy is needed. IPv6 is blocked completely.
$ranges = @('0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::/0')
if ((Get-Service MpsSvc).Status -ne 'Running') { throw 'FIREWALL_DISABLED' }
$profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
if ($profiles.Count -ne 3 -or @($profiles | Where-Object { $_.Enabled -ne 'True' }).Count) { throw 'FIREWALL_DISABLED' }
function Test-Rule {
  $rule = Get-NetFirewallRule -PolicyStore ActiveStore -Name $id -ErrorAction SilentlyContinue
  if (!$rule -or $rule.Enabled -ne 'True' -or $rule.Action -ne 'Block' -or $rule.Direction -ne 'Outbound' -or $rule.Profile -ne 'Any') {return $false}
  $application = $rule | Get-NetFirewallApplicationFilter
  $addresses = $rule | Get-NetFirewallAddressFilter
  $actual = @($addresses.RemoteAddress | ForEach-Object { if ($_ -in @('::/0','::/0.0.0.0','::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')) {'::/0'} else {$_} })
  return ($application.Program -eq $exe -and !(Compare-Object $actual $ranges))
}
if (Test-Rule) { exit 0 }
if (!$Install) { exit 10 }
Get-NetFirewallRule -Name $id -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name $id -DisplayName 'PM-Dock Claude outbound guard' -Direction Outbound -Program $exe -Action Block -Profile Any -RemoteAddress $ranges | Out-Null
if (!(Test-Rule)) {throw 'RULE_INACTIVE'}
