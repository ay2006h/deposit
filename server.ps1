# Pharmacy Financial System - Built-in Windows PowerShell Shared Server
# Runs without Node.js or Python using .NET HttpListener on port 8080

$ErrorActionPreference = "Stop"
$Port = if ($env:PORT) { [int]$env:PORT } else { 8080 }
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = Join-Path $RootDir "data"
$DbFile = Join-Path $DataDir "pharmacy_db.json"
$DbTmpFile = Join-Path $DataDir "pharmacy_db.tmp.json"
$DbBackupFile = Join-Path $DataDir "pharmacy_db.backup.json"
$PosSessionFile = Join-Path $DataDir "pos_sessions.json"
$PosSessionTmpFile = Join-Path $DataDir "pos_sessions.tmp.json"
$LabelRecipesFile = Join-Path $DataDir "label_recipes.json"
$LabelRecipesTmpFile = Join-Path $DataDir "label_recipes.tmp.json"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}

$MimeTypes = @{
    ".html" = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "application/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".jpg"  = "image/jpeg"
    ".jpeg" = "image/jpeg"
    ".ico"  = "image/x-icon"
}

function Send-JsonResponse($Response, [int]$StatusCode, [string]$JsonText) {
    $Bytes = $Utf8NoBom.GetBytes($JsonText)
    $Response.StatusCode = $StatusCode
    $Response.ContentType = "application/json; charset=utf-8"
    $Response.ContentLength64 = $Bytes.Length
    $Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
    $Response.OutputStream.Close()
}

function Read-DbEnvelope {
    foreach ($Candidate in @($DbFile, $DbBackupFile)) {
        if (-not (Test-Path $Candidate)) { continue }
        try {
            $Raw = [System.IO.File]::ReadAllText($Candidate, $Utf8NoBom).Trim()
            if ([string]::IsNullOrWhiteSpace($Raw)) { continue }
            $null = $Raw | ConvertFrom-Json
            $UpdMatch = [regex]::Match($Raw, '"updatedAt"\s*:\s*(\d+)')
            if ($UpdMatch.Success) {
                $Upd = [int64]$UpdMatch.Groups[1].Value
            } else {
                $Upd = [int64]([DateTimeOffset](Get-Item $Candidate).LastWriteTimeUtc).ToUnixTimeMilliseconds()
            }
            return @{ exists = $true; updatedAt = $Upd; rawJson = $Raw }
        } catch {}
    }
    return @{ exists = $false; updatedAt = 0; rawJson = "null" }
}

function Read-RequestBodyUtf8($Request) {
    $Reader = New-Object System.IO.StreamReader($Request.InputStream, $Utf8NoBom)
    $Body = $Reader.ReadToEnd()
    $Reader.Close()
    if ($null -eq $Body) { return "" }
    return $Body.Trim()
}

function Read-PosSessionRaw {
    if (Test-Path $PosSessionFile) {
        try {
            $Raw = [System.IO.File]::ReadAllText($PosSessionFile, $Utf8NoBom).Trim()
            if (-not [string]::IsNullOrWhiteSpace($Raw)) {
                $null = $Raw | ConvertFrom-Json
                return $Raw
            }
        } catch {}
    }
    return $null
}

$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add("http://localhost:$Port/")
$Listener.Prefixes.Add("http://127.0.0.1:$Port/")
$Listener.Start()

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Pharmacy Financial System - Shared Local Server Running" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Local Browser URL : http://localhost:$Port" -ForegroundColor Yellow
Write-Host "  Shared Database   : $DbFile"
Write-Host "  Keep this window open while using the system."
Write-Host "==========================================================" -ForegroundColor Cyan

try {
    while ($Listener.IsListening) {
        $Context = $Listener.GetContext()
        $Req = $Context.Request
        $Res = $Context.Response

        $Origin = $Req.Headers["Origin"]
        if ([string]::IsNullOrEmpty($Origin) -or $Origin -eq "null") {
            $Res.Headers["Access-Control-Allow-Origin"] = "*"
        } else {
            $Res.Headers["Access-Control-Allow-Origin"] = $Origin
            $Res.Headers["Vary"] = "Origin"
        }
        $Res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        $Res.Headers["Access-Control-Allow-Headers"] = "Content-Type, Access-Control-Request-Private-Network"
        $Res.Headers["Access-Control-Allow-Private-Network"] = "true"
        $Res.Headers["Cache-Control"] = "no-store, no-cache, must-revalidate"

        if ($Req.HttpMethod -eq "OPTIONS") {
            $Res.StatusCode = 204
            $Res.OutputStream.Close()
            continue
        }

        $PathName = [System.Uri]::UnescapeDataString($Req.Url.AbsolutePath)

        if ($PathName -eq "/api/ping" -and $Req.HttpMethod -eq "GET") {
            Send-JsonResponse $Res 200 "{`"ok`":true,`"serverId`":`"pharmacy-unified-server`",`"version`":`"3.3.1`",`"unified`":true,`"port`":$Port,`"posBridge`":true,`"labelBridge`":true}"
            continue
        }

        if ($PathName -eq "/api/pos/session" -and $Req.HttpMethod -eq "GET") {
            $PosRaw = Read-PosSessionRaw
            if ($null -ne $PosRaw -and $PosRaw.StartsWith("{")) {
                $Json = "{`"ok`":true," + $PosRaw.Substring(1)
            } else {
                $Json = "{`"ok`":true,`"updatedAt`":0,`"activeSession`":null,`"lastClosed`":null}"
            }
            Send-JsonResponse $Res 200 $Json
            continue
        }

        if ($PathName -eq "/api/pos/session-open" -and $Req.HttpMethod -eq "POST") {
            try {
                $Trimmed = Read-RequestBodyUtf8 $Req
                if ([string]::IsNullOrWhiteSpace($Trimmed)) {
                    Send-JsonResponse $Res 400 "{`"ok`":false,`"error`":`"Empty body`"}"
                    continue
                }
                $null = $Trimmed | ConvertFrom-Json
                $NowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $OutJson = "{`"updatedAt`":$NowMs,`"activeSession`":$Trimmed,`"lastClosed`":null}"
                [System.IO.File]::WriteAllText($PosSessionTmpFile, $OutJson, $Utf8NoBom)
                Move-Item -Path $PosSessionTmpFile -Destination $PosSessionFile -Force
                Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":$NowMs}"
            } catch {
                $ErrMsg = ($_.Exception.Message -replace '"', '\"')
                Send-JsonResponse $Res 500 "{`"ok`":false,`"error`":`"$ErrMsg`"}"
            }
            continue
        }

        if ($PathName -eq "/api/label/recipes" -and $Req.HttpMethod -eq "GET") {
            if (Test-Path $LabelRecipesFile) {
                try {
                    $Raw = [System.IO.File]::ReadAllText($LabelRecipesFile, $Utf8NoBom).Trim()
                    if (-not [string]::IsNullOrWhiteSpace($Raw)) {
                        $null = $Raw | ConvertFrom-Json
                        if ($Raw.StartsWith("{")) {
                            Send-JsonResponse $Res 200 ("{`"ok`":true," + $Raw.Substring(1))
                            continue
                        }
                    }
                } catch {}
            }
            Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":0,`"pinnedRecipes`":[],`"customMedicines`":[],`"printHistory`":[],`"settings`":{}}"
            continue
        }

        if ($PathName -eq "/api/label/recipes" -and $Req.HttpMethod -eq "POST") {
            try {
                $Trimmed = Read-RequestBodyUtf8 $Req
                if ([string]::IsNullOrWhiteSpace($Trimmed)) {
                    Send-JsonResponse $Res 400 "{`"ok`":false,`"error`":`"Empty body`"}"
                    continue
                }
                $null = $Trimmed | ConvertFrom-Json
                $NowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $OutJson = "{`"updatedAt`":$NowMs," + $Trimmed.Substring(1)
                [System.IO.File]::WriteAllText($LabelRecipesTmpFile, $OutJson, $Utf8NoBom)
                Move-Item -Path $LabelRecipesTmpFile -Destination $LabelRecipesFile -Force
                Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":$NowMs}"
            } catch {
                $ErrMsg = ($_.Exception.Message -replace '"', '\"')
                Send-JsonResponse $Res 500 "{`"ok`":false,`"error`":`"$ErrMsg`"}"
            }
            continue
        }

        if ($PathName -eq "/api/pos/session-close" -and $Req.HttpMethod -eq "POST") {
            try {
                $Trimmed = Read-RequestBodyUtf8 $Req
                $LastClosedRaw = "null"
                if (-not [string]::IsNullOrWhiteSpace($Trimmed)) {
                    $null = $Trimmed | ConvertFrom-Json
                    $LastClosedRaw = $Trimmed
                }
                $NowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $OutJson = "{`"updatedAt`":$NowMs,`"activeSession`":null,`"lastClosed`":$LastClosedRaw}"
                [System.IO.File]::WriteAllText($PosSessionTmpFile, $OutJson, $Utf8NoBom)
                Move-Item -Path $PosSessionTmpFile -Destination $PosSessionFile -Force
                Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":$NowMs}"
            } catch {
                $ErrMsg = ($_.Exception.Message -replace '"', '\"')
                Send-JsonResponse $Res 500 "{`"ok`":false,`"error`":`"$ErrMsg`"}"
            }
            continue
        }

        if ($PathName -eq "/api/label/recipes" -and $Req.HttpMethod -eq "GET") {
            if (Test-Path $LabelRecipesFile) {
                try {
                    $Raw = [System.IO.File]::ReadAllText($LabelRecipesFile, $Utf8NoBom).Trim()
                    if (-not [string]::IsNullOrWhiteSpace($Raw)) {
                        $null = $Raw | ConvertFrom-Json
                        if ($Raw.StartsWith("{")) {
                            Send-JsonResponse $Res 200 ("{`"ok`":true," + $Raw.Substring(1))
                            continue
                        }
                    }
                } catch {}
            }
            Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":0,`"pinnedRecipes`":[],`"customMedicines`":[],`"printHistory`":[],`"settings`":{}}"
            continue
        }

        if ($PathName -eq "/api/label/recipes" -and $Req.HttpMethod -eq "POST") {
            try {
                $Trimmed = Read-RequestBodyUtf8 $Req
                if ([string]::IsNullOrWhiteSpace($Trimmed)) {
                    Send-JsonResponse $Res 400 "{`"ok`":false,`"error`":`"Empty body`"}"
                    continue
                }
                $null = $Trimmed | ConvertFrom-Json
                $NowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $OutJson = "{`"updatedAt`":$NowMs," + $Trimmed.Substring(1)
                [System.IO.File]::WriteAllText($LabelRecipesTmpFile, $OutJson, $Utf8NoBom)
                Move-Item -Path $LabelRecipesTmpFile -Destination $LabelRecipesFile -Force
                Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":$NowMs}"
            } catch {
                $ErrMsg = ($_.Exception.Message -replace '"', '\"')
                Send-JsonResponse $Res 500 "{`"ok`":false,`"error`":`"$ErrMsg`"}"
            }
            continue
        }

        if ($PathName -eq "/api/state" -and $Req.HttpMethod -eq "GET") {
            $Db = Read-DbEnvelope
            $ExistsBool = if ($Db.exists) { "true" } else { "false" }
            if ($Req.QueryString["meta"] -eq "1") {
                $Json = "{`"ok`":true,`"exists`":$ExistsBool,`"updatedAt`":$($Db.updatedAt)}"
                Send-JsonResponse $Res 200 $Json
                continue
            }
            if (-not $Db.exists) {
                $Json = "{`"ok`":true,`"exists`":false,`"updatedAt`":0,`"state`":null}"
            } else {
                $Raw = $Db.rawJson
                if ($Raw -match '(?s)^\{\s*"updatedAt"\s*:.*?"state"\s*:') {
                    $Json = "{`"ok`":true,`"exists`":true," + $Raw.Substring(1)
                } elseif ($Raw -match '(?s)^\{\s*"state"\s*:') {
                    $Json = "{`"ok`":true,`"exists`":true,`"updatedAt`":$($Db.updatedAt)," + $Raw.Substring(1)
                } else {
                    $Json = "{`"ok`":true,`"exists`":true,`"updatedAt`":$($Db.updatedAt),`"state`":$Raw}"
                }
            }
            Send-JsonResponse $Res 200 $Json
            continue
        }

        if ($PathName -eq "/api/state" -and $Req.HttpMethod -eq "POST") {
            try {
                $Reader = New-Object System.IO.StreamReader($Req.InputStream, $Utf8NoBom)
                $Body = $Reader.ReadToEnd()
                $Reader.Close()

                $Trimmed = if ($null -ne $Body) { $Body.Trim() } else { "" }
                if ([string]::IsNullOrWhiteSpace($Trimmed)) {
                    Send-JsonResponse $Res 400 "{`"ok`":false,`"error`":`"Empty body`"}"
                    continue
                }
                # Validate JSON syntax without re-serializing (avoids PowerShell 5.1 DateTime/array mangling)
                $null = $Trimmed | ConvertFrom-Json
                $NowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

                if ($Trimmed -match '(?s)^\{\s*"state"\s*:') {
                    $OutJson = "{`"updatedAt`":$NowMs," + $Trimmed.Substring(1)
                } else {
                    $OutJson = "{`"updatedAt`":$NowMs,`"state`":$Trimmed}"
                }

                if (Test-Path $DbFile) {
                    Copy-Item -Path $DbFile -Destination $DbBackupFile -Force -ErrorAction SilentlyContinue
                }
                [System.IO.File]::WriteAllText($DbTmpFile, $OutJson, $Utf8NoBom)
                Move-Item -Path $DbTmpFile -Destination $DbFile -Force

                Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":$NowMs}"
            } catch {
                $ErrMsg = ($_.Exception.Message -replace '"', '\"')
                Send-JsonResponse $Res 500 "{`"ok`":false,`"error`":`"$ErrMsg`"}"
            }
            continue
        }

        if ($PathName -eq "/api/label/recipes" -and $Req.HttpMethod -eq "GET") {
            if (Test-Path $LabelRecipesFile) {
                try {
                    $Raw = [System.IO.File]::ReadAllText($LabelRecipesFile, $Utf8NoBom).Trim()
                    if (-not [string]::IsNullOrWhiteSpace($Raw)) {
                        $null = $Raw | ConvertFrom-Json
                        if ($Raw.StartsWith("{")) {
                            Send-JsonResponse $Res 200 ("{`"ok`":true," + $Raw.Substring(1))
                            continue
                        }
                    }
                } catch {}
            }
            Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":0,`"pinnedRecipes`":[],`"customMedicines`":[],`"printHistory`":[],`"settings`":{}}"
            continue
        }

        if ($PathName -eq "/api/label/recipes" -and $Req.HttpMethod -eq "POST") {
            try {
                $Trimmed = Read-RequestBodyUtf8 $Req
                if ([string]::IsNullOrWhiteSpace($Trimmed)) {
                    Send-JsonResponse $Res 400 "{`"ok`":false,`"error`":`"Empty body`"}"
                    continue
                }
                $null = $Trimmed | ConvertFrom-Json
                $NowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $OutJson = "{`"updatedAt`":$NowMs," + $Trimmed.Substring(1)
                [System.IO.File]::WriteAllText($LabelRecipesTmpFile, $OutJson, $Utf8NoBom)
                Move-Item -Path $LabelRecipesTmpFile -Destination $LabelRecipesFile -Force
                Send-JsonResponse $Res 200 "{`"ok`":true,`"updatedAt`":$NowMs}"
            } catch {
                $ErrMsg = ($_.Exception.Message -replace '"', '\"')
                Send-JsonResponse $Res 500 "{`"ok`":false,`"error`":`"$ErrMsg`"}"
            }
            continue
        }

        $RelPath = if ($PathName -eq "/") { "/index.html" } else { $PathName }
        if ($RelPath -eq "/favicon.ico" -and -not (Test-Path (Join-Path $RootDir "favicon.ico"))) {
            $RelPath = "/favicon.svg"
        }

        $FullTarget = [System.IO.Path]::GetFullPath((Join-Path $RootDir $RelPath.TrimStart("/")))
        if (-not $FullTarget.StartsWith($RootDir) -or $FullTarget.StartsWith($DataDir)) {
            $Res.StatusCode = 403
            $Res.OutputStream.Close()
            continue
        }

        if (-not (Test-Path $FullTarget -PathType Leaf)) {
            $Res.StatusCode = 404
            $Res.OutputStream.Close()
            continue
        }

        $Ext = [System.IO.Path]::GetExtension($FullTarget).ToLowerInvariant()
        $Res.ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
        $FileBytes = [System.IO.File]::ReadAllBytes($FullTarget)
        $Res.StatusCode = 200
        $Res.ContentLength64 = $FileBytes.Length
        $Res.OutputStream.Write($FileBytes, 0, $FileBytes.Length)
        $Res.OutputStream.Close()
    }
} finally {
    $Listener.Stop()
}
