param(
  [int]$Port = 4173,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

$mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.js'   = 'text/javascript; charset=utf-8'
  '.mjs'  = 'text/javascript; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.png'  = 'image/png'
  '.jpg'  = 'image/jpeg'
  '.svg'  = 'image/svg+xml'
  '.ico'  = 'image/x-icon'
  '.woff2'= 'font/woff2'
}

$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add("http://localhost:$Port/")
try {
  $listener.Start()
} catch {
  Write-Host "Port $Port is busy. Trying 4174..." -ForegroundColor Yellow
  $Port = 4174
  $listener = [System.Net.HttpListener]::new()
  $listener.Prefixes.Add("http://localhost:$Port/")
  $listener.Start()
}

# ── online room relay ────────────────────────────────────────
# Browsers talk to /ws; up to four drivers per 4-letter room code.
$utf8 = [Text.Encoding]::UTF8
$clients = @{}
$rooms = @{}
$nextId = 0
$inv = [Globalization.CultureInfo]::InvariantCulture

function Num($v) {
  try { $d = [double]$v } catch { return '0' }
  if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return '0' }
  return $d.ToString('0.##', $inv)
}

function Send-Text($socket, [string]$text) {
  if ($null -eq $socket) { return }
  try {
    if ($socket.State -ne [System.Net.WebSockets.WebSocketState]::Open) { return }
    $bytes = $utf8.GetBytes($text)
    $seg = [System.ArraySegment[byte]]::new($bytes)
    $socket.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [System.Threading.CancellationToken]::None).Wait(1200) | Out-Null
  } catch { }
}

function Send-Room([string]$code, [string]$text, [int]$except) {
  if (-not $rooms.ContainsKey($code)) { return }
  foreach ($cid in @($rooms[$code].Players.Keys)) {
    if ($cid -eq $except) { continue }
    $pc = $clients[$cid]
    if ($pc) { Send-Text $pc.Socket $text }
  }
}

function Drop-Client([int]$id) {
  $c = $clients[$id]
  if ($null -eq $c) { return }
  $clients.Remove($id)
  $code = $c.Room
  if ($c.Joined -and $code -and $rooms.ContainsKey($code)) {
    $room = $rooms[$code]
    $room.Players.Remove($id)
    Send-Room $code ('{"t":"leave","id":' + $id + '}') $id
    if ($room.Players.Count -eq 0) {
      $rooms.Remove($code)
    } elseif ($room.Host -eq $id) {
      $newHost = @($room.Players.Keys | Sort-Object)[0]
      $room.Host = $newHost
      Send-Room $code ('{"t":"host","id":' + $newHost + '}') -1
    }
  }
  try { $c.Socket.Abort() } catch { }
  try { $c.Socket.Dispose() } catch { }
}

function Handle-Message($c, [string]$text) {
  $msg = $null
  try { $msg = $text | ConvertFrom-Json } catch { return }
  if ($null -eq $msg -or -not $msg.t) { return }
  $type = [string]$msg.t

  if ($type -eq 'hello') {
    if ($c.Joined) { return }
    $code = ([string]$msg.room).ToUpperInvariant() -replace '[^A-Z0-9]', ''
    $name = ([string]$msg.name) -replace '[^\w \-\.]', ''
    $name = $name.Trim()
    if ($name.Length -eq 0) { $name = 'DRIVER' }
    if ($name.Length -gt 14) { $name = $name.Substring(0, 14) }
    $car = ([string]$msg.car) -replace '[^a-z0-9_]', ''
    if ($car.Length -gt 24) { $car = $car.Substring(0, 24) }
    $paint = [string]$msg.paint
    if ($paint -notmatch '^#[0-9a-fA-F]{6}$') { $paint = '#2f6fa8' }
    $create = $false
    try { $create = [bool]$msg.create } catch { }

    if ($code.Length -lt 3 -or $code.Length -gt 6) {
      Send-Text $c.Socket '{"t":"error","msg":"Enter a valid room code."}'
      return
    }
    if ($create) {
      if ($rooms.ContainsKey($code)) {
        Send-Text $c.Socket '{"t":"error","msg":"That room code is taken. Try another."}'
        return
      }
      $rooms[$code] = @{ Host = $c.Id; Started = $false; Players = @{} }
    } else {
      if (-not $rooms.ContainsKey($code)) {
        Send-Text $c.Socket '{"t":"error","msg":"Room not found. Check the code."}'
        return
      }
      if ($rooms[$code].Players.Count -ge 4) {
        Send-Text $c.Socket '{"t":"error","msg":"That room is full (4 drivers max)."}'
        return
      }
    }

    $c.Joined = $true
    $c.Room = $code
    $c.Name = $name
    $c.Car = $car
    $c.Paint = $paint
    $room = $rooms[$code]
    $room.Players[$c.Id] = $true

    $parts = @()
    foreach ($memberId in @($room.Players.Keys | Sort-Object)) {
      $pc = $clients[$memberId]
      if (-not $pc) { continue }
      $h = 'false'
      if ($memberId -eq $room.Host) { $h = 'true' }
      $parts += ('{"id":' + $memberId + ',"name":"' + $pc.Name + '","host":' + $h + ',"car":"' + $pc.Car + '","paint":"' + $pc.Paint + '"}')
    }
    $started = 'false'
    if ($room.Started) { $started = 'true' }
    Send-Text $c.Socket ('{"t":"welcome","id":' + $c.Id + ',"room":"' + $code + '","host":' + $room.Host + ',"started":' + $started + ',"players":[' + ($parts -join ',') + ']}')
    Send-Room $code ('{"t":"join","id":' + $c.Id + ',"name":"' + $name + '","car":"' + $car + '","paint":"' + $paint + '"}') $c.Id
    Write-Host ("  room {0} - {1} joined - {2}/4" -f $code, $name, $room.Players.Count) -ForegroundColor DarkGray
    return
  }

  if (-not $c.Joined) { return }

  if ($type -eq 'start') {
    if ($rooms.ContainsKey($c.Room)) {
      $rooms[$c.Room].Started = $true
      Send-Room $c.Room '{"t":"start"}' -1
      Write-Host ("  room {0} - rolling out" -f $c.Room) -ForegroundColor DarkGray
    }
    return
  }

  if ($type -eq 'state') {
    $line = '{"t":"state","id":' + $c.Id +
      ',"x":' + (Num $msg.x) + ',"y":' + (Num $msg.y) + ',"z":' + (Num $msg.z) +
      ',"yaw":' + (Num $msg.yaw) + ',"kmh":' + (Num $msg.kmh) + '}'
    Send-Room $c.Room $line $c.Id
    return
  }

  if ($type -eq 'leave') { Drop-Client $c.Id }
}

function Poll-Clients {
  if ($clients.Count -eq 0) { return }
  foreach ($key in @($clients.Keys)) {
    $c = $clients[$key]
    if ($null -eq $c -or $null -eq $c.Task) { continue }
    if (-not $c.Task.IsCompleted) { continue }
    $res = $null
    $ok = $true
    try { $res = $c.Task.Result } catch { $ok = $false }
    if (-not $ok) { Drop-Client $c.Id; continue }
    if ($res.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
      Drop-Client $c.Id
      continue
    }
    $text = ''
    if ($res.Count -gt 0) { $text = $utf8.GetString($c.Buf, 0, $res.Count) }
    try {
      $c.Task = $c.Socket.ReceiveAsync([System.ArraySegment[byte]]::new($c.Buf), [System.Threading.CancellationToken]::None)
    } catch { Drop-Client $c.Id; continue }
    if ($text.Length -gt 0) { Handle-Message $c $text }
  }
}

function Serve-Static($context) {
  $req = $context.Request
  $res = $context.Response
  $path = [Uri]::UnescapeDataString($req.Url.AbsolutePath)
  if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
  $rel = $path.TrimStart('/') -replace '/', [IO.Path]::DirectorySeparatorChar
  $file = Join-Path $root $rel

  $full = [IO.Path]::GetFullPath($file)
  if (-not $full.StartsWith([IO.Path]::GetFullPath($root), [StringComparison]::OrdinalIgnoreCase)) {
    $res.StatusCode = 403
    $res.Close()
    return
  }

  if (Test-Path -LiteralPath $full -PathType Leaf) {
    $ext = [IO.Path]::GetExtension($full).ToLowerInvariant()
    $type = $mime[$ext]
    if (-not $type) { $type = 'application/octet-stream' }
    $bytes = [IO.File]::ReadAllBytes($full)
    $res.ContentType = $type
    $res.Headers['Cache-Control'] = 'no-store, no-cache, must-revalidate'
    $res.Headers['Pragma'] = 'no-cache'
    $res.Headers['Expires'] = '0'
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
  } else {
    $res.StatusCode = 404
    $msg = [Text.Encoding]::UTF8.GetBytes('Not found: ' + $path)
    $res.ContentType = 'text/plain'
    $res.OutputStream.Write($msg, 0, $msg.Length)
  }
  $res.OutputStream.Close()
}

# ── local portal stub ────────────────────────────────────────
# The real account service is the hosted Function. These are the same paths with
# the same shapes, answered from memory, so the game boots and can be tested on
# this machine. Any name and password is accepted; the driver is never an owner,
# so the dashboard still needs the hosted site.
function Serve-Portal($context) {
  $res = $context.Response
  $path = $context.Request.Url.AbsolutePath -replace '^/functions/v1/app', ''

  $name = 'TESTER'
  try {
    $reader = [IO.StreamReader]::new($context.Request.InputStream, [Text.Encoding]::UTF8)
    $raw = $reader.ReadToEnd()
    if ($raw.Length -gt 0) {
      $body = $raw | ConvertFrom-Json
      $asked = ([string]$body.username) -replace '[^\w \-\.]', ''
      if ($asked.Trim().Length -ge 3) { $name = $asked.Trim() }
    }
  } catch { }
  if ($name.Length -gt 24) { $name = $name.Substring(0, 24) }
  $user = '{"id":"local-test-driver","username":"' + $name + '"}'

  $json = '{"ok":true}'
  switch ($path) {
    '/api/status' {
      $json = '{"ok":true,"ownerClaimed":true,"playersTotal":1,"access":{"maintenance":false,"signupsOpen":true},"tuning":{},"user":null}'
    }
    '/api/health' { $json = '{"ok":true}' }
    '/api/visit' { $json = '{"ok":true,"signedIn":false,"visits":1}' }
    '/api/me' { $json = '{"user":' + $user + '}' }
    { $_ -in @('/api/login', '/api/register') } { $json = '{"user":' + $user + '}' }
    '/api/claim-owner' { $json = '{"user":' + $user + ',"admin":false}' }
  }
  $bytes = $utf8.GetBytes($json)
  $res.StatusCode = 200
  $res.ContentType = 'application/json; charset=utf-8'
  $res.Headers['Cache-Control'] = 'no-store'
  $res.ContentLength64 = $bytes.Length
  $res.OutputStream.Write($bytes, 0, $bytes.Length)
  $res.OutputStream.Close()
}

Write-Host ""
Write-Host "  APEX NIGHTS" -ForegroundColor Yellow
Write-Host "  http://localhost:$Port" -ForegroundColor Cyan
Write-Host "  ONLINE ROOMS - ws://localhost:$Port/ws" -ForegroundColor DarkCyan
Write-Host "  Press Ctrl+C to stop the server." -ForegroundColor DarkGray
Write-Host ""

if (-not $NoBrowser) { Start-Process "http://localhost:$Port/" }

$pending = $listener.GetContextAsync()
while ($listener.IsListening) {
  $got = $false
  try { $got = $pending.Wait(10) } catch { }
  if ($got) {
    try {
      $context = $pending.Result
      $pending = $listener.GetContextAsync()
      $req = $context.Request
      if ($req.IsWebSocketRequest -and $req.Url.AbsolutePath -eq '/ws') {
        $wsContext = $context.AcceptWebSocketAsync([NullString]::Value).Result
        $socket = $wsContext.WebSocket
        $nextId++
        $c = @{
          Id = $nextId; Name = ''; Room = ''; Car = ''; Paint = '';
          Socket = $socket; Buf = (New-Object 'byte[]' 8192); Task = $null; Joined = $false;
        }
        $clients[$c.Id] = $c
        $c.Task = $socket.ReceiveAsync([System.ArraySegment[byte]]::new($c.Buf), [System.Threading.CancellationToken]::None)
      } elseif ($req.Url.AbsolutePath.StartsWith('/functions/v1/app')) {
        Serve-Portal $context
      } else {
        Serve-Static $context
      }
    } catch {
      Write-Host $_.Exception.Message -ForegroundColor DarkRed
    }
  }
  Poll-Clients
}
