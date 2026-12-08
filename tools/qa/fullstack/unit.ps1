# Take an X3.Q simulator meter offline/online. Usage: .\unit.ps1 13 off   |   .\unit.ps1 13 on   |   .\unit.ps1 all on
# Control port is preset to the X3.Q simulator (127.0.0.1:3234); any address outside 127.0.0.1:3230-3239 is refused.
param([Parameter(Mandatory)][string]$Unit, [Parameter(Mandatory)][ValidateSet('on', 'off')][string]$State, [string]$Control = '127.0.0.1:3234')
$h, $p = $Control.Split(':')
if ($h -ne '127.0.0.1' -or [int]$p -lt 3230 -or [int]$p -gt 3239) { throw "refusing control address $Control (X3.Q uses 127.0.0.1:3230-3239 only)" }
$cmd = if ($Unit -eq 'all') { if ($State -eq 'off') { 'alloff' } else { 'allon' } } else { "$State $Unit" }
$c = [Net.Sockets.TcpClient]::new($h, [int]$p)
try {
    $s = $c.GetStream(); $c.ReceiveTimeout = 3000
    $b = [Text.Encoding]::ASCII.GetBytes("$cmd`n"); $s.Write($b, 0, $b.Length)
    $buf = New-Object byte[] 512; $n = $s.Read($buf, 0, 512)
    [Text.Encoding]::ASCII.GetString($buf, 0, $n).Trim()
} finally { $c.Close() }
