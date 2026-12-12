# Minimal static file server for testing the PWA locally (no Node/Python needed):  powershell -File serve.ps1 [-Port 5090]
param([int]$Port = 5090, [string]$Root = $PSScriptRoot)
$Root = (Resolve-Path $Root).Path
$mime = @{ '.html'='text/html; charset=utf-8'; '.js'='text/javascript; charset=utf-8'; '.css'='text/css; charset=utf-8'; '.json'='application/json'; '.webmanifest'='application/manifest+json'; '.svg'='image/svg+xml'; '.png'='image/png' }
$l = New-Object System.Net.HttpListener; $l.Prefixes.Add("http://localhost:$Port/"); $l.Start(); Write-Host "Serving $Root on http://localhost:$Port/"
while ($l.IsListening) {
  $c = $l.GetContext(); $p = $c.Request.Url.AbsolutePath; if ($p -eq '/') { $p = '/index.html' }
  $f = Join-Path $Root ($p.TrimStart('/') -replace '/', '\')
  if ((Test-Path $f -PathType Leaf) -and $f.StartsWith($Root)) { $b = [IO.File]::ReadAllBytes($f); $c.Response.ContentType = $mime[[IO.Path]::GetExtension($f)]; $c.Response.Headers['Cache-Control'] = 'no-cache'; $c.Response.OutputStream.Write($b, 0, $b.Length) }
  else { $c.Response.StatusCode = 404 }
  $c.Response.Close()
}
