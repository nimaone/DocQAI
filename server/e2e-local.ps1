$ErrorActionPreference = 'Stop'

# --- Start API server in background ---
$server = Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory "J:\project\DocQAI\server" -PassThru -WindowStyle Hidden

try {
  # --- Wait for readiness ---
  $ready = $false
  foreach ($i in 1..30) {
    try { $r = curl.exe -s http://localhost:3000/ping; if ($r -like '"ok":true*') { $ready = $true; break } } catch {}
    Start-Sleep 1
  }
  if (-not $ready) { throw "Server did not become ready" }
  Write-Output "SERVER READY"

  # --- Login as admin ---
  $login = curl.exe -s -X POST http://localhost:3000/api/auth/login -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'
  $token = ($login | ConvertFrom-Json).token
  if (-not $token) { throw "Login failed: $login" }
  Write-Output "LOGIN OK"

  $auth = "Authorization: Bearer $token"

  # --- Models list (from J:\lmstudio_models + J:\HuggingFace_Cache\hub) ---
  $models = curl.exe -s -H $auth http://localhost:3000/api/settings/models | ConvertFrom-Json
  Write-Output ("MODELS: total=" + $models.models.Count + " first=" + $models.models[0].name)

  # --- Cap max tokens for a quick test ---
  curl.exe -s -X PATCH http://localhost:3000/api/settings/responseMaxLength -H $auth -H "Content-Type: application/json" -d '{"value":150}' | Out-Null

  # --- Upload a Persian test document ---
  $docPath = Join-Path $env:TEMP "docqai-e2e-faacterial.txt"
  Set-Content -Path $docPath -Value "رستوران ملوس در خیابان انقلاب شماره ۱۲ واقع شده است. upsold غذاها: کباب کوبیدی 250 هزار تومان. جوجه کباب 200 هزار تومان. فیلور ساعت 11 تا 23 است. تیم این رستوران در سال ۱۳۹۵ تشکیل شد." -Encoding UTF8
  $upload = curl.exe -s -X POST http://localhost:3000/api/documents/upload -H $auth -F "document=@$docPath" | ConvertFrom-Json
  $docId = $upload.document._id
  if (-not $docId) { throw "Upload failed: $upload" }
  Write-Output "UPLOAD OK: $docId"

  # --- Wait for processing (in-process bge-m3 embedding) ---
  $status = $null
  foreach ($i in 1..60) {
    Start-Sleep 2
    $doc = curl.exe -s -H $auth http://localhost:3000/api/documents | ConvertFrom-Json
    $found = $doc.documents | Where-Object { $_._id -eq $docId }
    if ($found) { Write-Output ("  status=" + $found.status + " progress=" + $found.processingProgress); if ($found.status -eq "processed" -or $found.status -eq "error") { $status = $found; break } }
  }
  if (-not $status -or $status.status -ne "processed") { throw "Document not processed" }
  Write-Output "PROCESS OK (chunks=$($status.chunks))"

  # --- Create chat session + ask a question (local Ministral on CPU) ---
  $ses = curl.exe -s -X POST http://localhost:3000/api/chat-sessions -H $auth -H "Content-Type: application/json" -d ('{"name":"E2E","documentIds":["' + $docId + '"]}') | ConvertFrom-Json
  $sesId = $ses.session.id
  if (-not $sesId) { throw "Session failed: $ses" }
  Write-Output "SESSION OK: $sesId"

  $q = [uri]::EscapeDataString('غذای کباب کوبیدی چند تومان است؟ کوتاه جواب بده.')
  $body = '{"question":"' + ([System.Text.Encoding]::UTF8.GetString([System.Text.Encoding]::UTF8.GetBytes('غذای کباب کوبیدی چند تومان است؟'))) + '"}'
  $t0 = Get-Date
  $resp = curl.exe -s -X POST "http://localhost:3000/api/chat-sessions/$sesId/messages" -H $auth -H "Content-Type: application/json" -d $body
  $dt = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
  $json = $resp | ConvertFrom-Json
  if (-not $json.assistantMessage) { throw "Chat failed: $resp" }
  Write-Output "CHAT OK in ${dt}s"
  Write-Output ("ANSWER: " + $json.assistantMessage.content)
  Write-Output ("SOURCES: " + ($json.assistantMessage.sources | ForEach-Object { $_.document + "@" + $_.chunkIndex + "(" + $_.relevance + ")" }))

  Write-Output "E2E ALL PASS"
} finally {
  if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  Write-Output "server stopped"
}
