# Override an X3.Q simulator meter's load live. Usage: .\set-load.ps1 11 75   |   .\set-load.ps1 11 auto
# Control port is preset to the X3.Q simulator (127.0.0.1:3234); any address outside 127.0.0.1:3230-3239 is refused.
param([Parameter(Mandatory)][string]$Unit, [Parameter(Mandatory)][string]$Kw, [string]$Control = '127.0.0.1:3234')
$h, $p = $Control.Split(':')
if ($h -ne '127.0.0.1' -or [int]$p -lt 3230 -or [int]$p -gt 3239) { throw "refusing control address $Control (X3.Q uses 127.0.0.1:3230-3239 only)" }
$c = [Net.Sockets.TcpClient]::new($h, [int]$p)
try {
    $s = $c.GetStream(); $c.ReceiveTimeout = 3000
    $b = [Text.Encoding]::ASCII.GetBytes("load $Unit $Kw`n"); $s.Write($b, 0, $b.Length)
    $buf = New-Object byte[] 512; $n = $s.Read($buf, 0, 512)
    [Text.Encoding]::ASCII.GetString($buf, 0, $n).Trim()
} finally { $c.Close() }
