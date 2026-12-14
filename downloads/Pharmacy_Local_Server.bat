<# : Pharmacy Unified Sync and Print Server (Batch launcher - ASCII only)
@echo off
title Pharmacy Unified Sync ^& Print Server (Ports 8080 ^& 9123)
cd /d "%~dp0"
set "PFS_SELF=%~f0"
set "PFS_LAUNCH_DIR=%~dp0"
set "PFS_ARG=%~1"
powershell -NoProfile -ExecutionPolicy Bypass -Sta -Command "$s=[System.IO.File]::ReadAllText($env:PFS_SELF,[System.Text.Encoding]::UTF8); Invoke-Expression $s"
exit /b
#>

# ===================== PowerShell Unified Service =====================
$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$serverId = "pharmacy-unified-server"
$serverVersion = "3.6.0"
$syncPort = if ($env:PFS_PORT_SYNC) { [int]$env:PFS_PORT_SYNC } else { 8080 }
$printPort = if ($env:PFS_PORT_PRINT) { [int]$env:PFS_PORT_PRINT } else { 9123 }
$lanStocktakePort = if ($env:PFS_PORT_STOCKTAKE_LAN) { [int]$env:PFS_PORT_STOCKTAKE_LAN } else { 8085 }
$versionManifestUrls = @(
    "https://deposit-rust-three.vercel.app/downloads/server_version.json",
    "https://label.ahesolu.com/downloads/server_version.json",
    "https://data.ahesolu.com/downloads/server_version.json"
)
$versionManifestUrl = $versionManifestUrls[0]

$cfgDir = Join-Path $env:APPDATA "Pharmacy_Unified_Server"
if (-not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null }
$configFile = Join-Path $cfgDir "config.json"
$servicePs1 = Join-Path $cfgDir "Pharmacy_Unified_Service.ps1"
$launcherVbs = Join-Path $cfgDir "Pharmacy_Unified_Start.vbs"
$stopBat = Join-Path $cfgDir "Stop_Pharmacy_Unified_Server.bat"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-StartupVbsPath {
    $startupDir = [Environment]::GetFolderPath("Startup")
    if ($startupDir) { return (Join-Path $startupDir "Pharmacy_Unified_Server.vbs") }
    return $null
}

function Test-AutoStartEnabled {
    $startupVbs = Get-StartupVbsPath
    if ($startupVbs -and (Test-Path $startupVbs)) { return $true }
    try {
        $p = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "Pharmacy_Unified_Server" -ErrorAction SilentlyContinue
        if ($p) { return $true }
    } catch {}
    return $false
}

function Enable-UnifiedAutoStart([string]$vbsPath) {
    $startupVbs = Get-StartupVbsPath
    if ($startupVbs) {
        Copy-Item -Path $vbsPath -Destination $startupVbs -Force -ErrorAction SilentlyContinue
    }
    try {
        Set-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "Pharmacy_Unified_Server" -Value "wscript.exe //B //Nologo `"$vbsPath`"" -Force -ErrorAction SilentlyContinue
    } catch {}
}

function Disable-UnifiedAutoStart {
    $startupVbs = Get-StartupVbsPath
    if ($startupVbs -and (Test-Path $startupVbs)) {
        Remove-Item -Path $startupVbs -Force -ErrorAction SilentlyContinue
    }
    try {
        $startupDir = [Environment]::GetFolderPath("Startup")
        if ($startupDir) {
            foreach ($legacyName in @("PharmacySyncServerSilent.vbs", "AHL_Print_Server.vbs")) {
                $legacyPath = Join-Path $startupDir $legacyName
                if (Test-Path $legacyPath) { Remove-Item -Path $legacyPath -Force -ErrorAction SilentlyContinue }
            }
            Get-ChildItem -Path $startupDir -Filter "*Pharmacy*Local*Server*" -ErrorAction SilentlyContinue |
                ForEach-Object { Remove-Item -Path $_.FullName -Force -ErrorAction SilentlyContinue }
        }
    } catch {}
    try {
        Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "Pharmacy_Unified_Server" -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "AHL_Print_Server" -ErrorAction SilentlyContinue
    } catch {}
}

# Handle --disable-autostart flag
if ($env:PFS_ARG -eq "--disable-autostart") {
    Disable-UnifiedAutoStart
    Write-Host "==============================================================" -ForegroundColor Yellow
    Write-Host "  [REMOVED] Windows Auto-Start has been disabled." -ForegroundColor Yellow
    Write-Host "  Run Pharmacy_Local_Server.bat again anytime to re-enable." -ForegroundColor Gray
    Write-Host "==============================================================" -ForegroundColor Yellow
    Start-Sleep -Seconds 3
    exit
}

# -----------------------------------------------------------
# MODE 1: INSTALLER & BACKGROUND LAUNCHER
# -----------------------------------------------------------
if ($env:PFS_UNIFIED_DAEMON -ne "1") {
    Write-Host "==============================================================" -ForegroundColor Cyan
    Write-Host "  Pharmacy Unified Sync & Print Server (Ports $syncPort & $printPort)" -ForegroundColor Green
    Write-Host "==============================================================" -ForegroundColor Cyan
    Write-Host "[1/4] Stopping any previous Sync / Print server instances..." -ForegroundColor Cyan

    try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$printPort/shutdown" -TimeoutSec 1 -ErrorAction SilentlyContinue | Out-Null } catch {}
    try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$syncPort/api/shutdown" -TimeoutSec 1 -ErrorAction SilentlyContinue | Out-Null } catch {}
    try {
        $ancestorIds = New-Object 'System.Collections.Generic.HashSet[int]'
        $curPid = $PID
        for ($hop = 0; $hop -lt 10; $hop++) {
            [void]$ancestorIds.Add($curPid)
            $pObj = Get-CimInstance Win32_Process -Filter "ProcessId=$curPid" -ErrorAction SilentlyContinue
            if (-not $pObj -or -not $pObj.ParentProcessId -or $pObj.ParentProcessId -le 0) { break }
            $curPid = [int]$pObj.ParentProcessId
        }
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object {
                (-not $ancestorIds.Contains([int]$_.ProcessId)) -and
                (
                    ($_.Name -match "powershell|pwsh" -and $_.CommandLine -match "AHL_Print_Service\.ps1|Pharmacy_Unified_Service\.ps1|Pharmacy_Local_Server|AHL_Print_Server|PS_SERVER_START|SELF_FILE|PFS_SELF|PFS_UNIFIED_DAEMON|server\.ps1") -or
                    ($_.Name -match "^cmd(\.exe)?$" -and $_.CommandLine -match "Pharmacy_Local_Server|AHL_Print_Server") -or
                    ($_.Name -match "^node(\.exe)?$" -and $_.CommandLine -match "Pharmacy_Node_Server\.js") -or
                    ($_.Name -match "^pythonw?(\.exe)?$" -and $_.CommandLine -match "printer_service\.py")
                )
            } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch {}
    for ($w = 0; $w -lt 10; $w++) {
        $busySync = $false
        $busyPrint = $false
        try { Invoke-RestMethod -Uri "http://127.0.0.1:$syncPort/api/ping" -TimeoutSec 1 -ErrorAction Stop | Out-Null; $busySync = $true } catch {}
        try { Invoke-RestMethod -Uri "http://127.0.0.1:$printPort/status" -TimeoutSec 1 -ErrorAction Stop | Out-Null; $busyPrint = $true } catch {}
        if (-not $busySync -and -not $busyPrint) { break }
        Start-Sleep -Milliseconds 250
    }

    $launchDir = if ($env:PFS_LAUNCH_DIR) { $env:PFS_LAUNCH_DIR.TrimEnd('\') } else { (Get-Location).Path }
    $legacyDataDir = Join-Path $launchDir "data"
    $launchPharmacyDataDir = Join-Path $launchDir "PharmacyData"

    $existingPrinter = ""
    $existingDataDir = ""
    if (Test-Path $configFile) {
        try {
            $oldCfg = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($oldCfg -and $oldCfg.printer) { $existingPrinter = [string]$oldCfg.printer }
            if ($oldCfg -and $oldCfg.dataDir) { $existingDataDir = [string]$oldCfg.dataDir }
        } catch {}
    }

    if ((Test-Path (Join-Path $legacyDataDir "pharmacy_db.json")) -or (Test-Path (Join-Path $legacyDataDir "label_recipes.json"))) {
        $resolvedDataDir = $legacyDataDir
    } elseif ((Test-Path (Join-Path $launchPharmacyDataDir "pharmacy_db.json")) -or (Test-Path (Join-Path $launchPharmacyDataDir "label_recipes.json"))) {
        $resolvedDataDir = $launchPharmacyDataDir
    } elseif ($existingDataDir -and (Test-Path $existingDataDir)) {
        $resolvedDataDir = $existingDataDir
    } elseif ($launchDir -match '\\Downloads$') {
        $resolvedDataDir = Join-Path $cfgDir "PharmacyData"
    } else {
        $resolvedDataDir = $launchPharmacyDataDir
    }
    if (-not (Test-Path $resolvedDataDir)) { New-Item -ItemType Directory -Path $resolvedDataDir -Force | Out-Null }

    $cfgJson = (@{ serverId = $serverId; version = $serverVersion; printer = $existingPrinter; dataDir = $resolvedDataDir } | ConvertTo-Json)
    [System.IO.File]::WriteAllText($configFile, $cfgJson, $utf8NoBom)

    Write-Host "[2/4] Installing unified service files to $cfgDir ..." -ForegroundColor Cyan
    $sourcePath = $env:PFS_SELF
    if (-not $sourcePath -or -not (Test-Path $sourcePath)) { $sourcePath = $MyInvocation.MyCommand.Path }
    if ($sourcePath -and (Test-Path $sourcePath)) {
        $rawScript = [System.IO.File]::ReadAllText($sourcePath, [System.Text.Encoding]::UTF8)
        [System.IO.File]::WriteAllText($servicePs1, $rawScript, (New-Object System.Text.UTF8Encoding($true)))
    }

    $vbsContent = @"
Set sh = CreateObject("WScript.Shell")
Set env = sh.Environment("PROCESS")
env("PFS_UNIFIED_DAEMON") = "1"
env("PFS_SELF") = "$servicePs1"
env("PFS_DATA_DIR") = "$resolvedDataDir"
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -Sta -WindowStyle Hidden -File ""$servicePs1""", 0, False
"@
    [System.IO.File]::WriteAllText($launcherVbs, $vbsContent, [System.Text.Encoding]::ASCII)

    $stopContent = @"
@echo off
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:$syncPort/api/shutdown' -TimeoutSec 1 | Out-Null } catch {}; try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:$printPort/shutdown' -TimeoutSec 1 | Out-Null } catch {}; Get-CimInstance Win32_Process | Where-Object { `$_.CommandLine -match 'Pharmacy_Unified_Service\.ps1|AHL_Print_Service\.ps1|Pharmacy_Local_Server|AHL_Print_Server|PS_SERVER_START|SELF_FILE|Pharmacy_Node_Server\.js|printer_service\.py' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Pharmacy Unified Server stopped.
timeout /t 2 >nul
"@
    [System.IO.File]::WriteAllText($stopBat, $stopContent, [System.Text.Encoding]::ASCII)

    Write-Host "[3/4] Configuring Windows Auto-Start & System Tray..." -ForegroundColor Cyan
    Disable-UnifiedAutoStart
    Enable-UnifiedAutoStart -vbsPath $launcherVbs
    Write-Host "      [OK] Auto-Start enabled (Startup folder + Registry Run)" -ForegroundColor Green

    $lanFirewallOk = $false
    try {
        $fwExisting = & netsh advfirewall firewall show rule name="PharPlus LAN Scanner $lanStocktakePort" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $lanFirewallOk = $true
        } else {
            & netsh advfirewall firewall add rule name="PharPlus LAN Scanner $lanStocktakePort" dir=in action=allow protocol=TCP localport=$lanStocktakePort profile=private,domain 2>$null | Out-Null
            if ($LASTEXITCODE -eq 0) { $lanFirewallOk = $true }
        }
    } catch {}

    Write-Host "[4/4] Starting Unified Server in background..." -ForegroundColor Cyan
    try {
        Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "wscript.exe //B //Nologo `"$launcherVbs`"" } | Out-Null
    } catch {
        Start-Process -FilePath "wscript.exe" -ArgumentList "//B", "//Nologo", "`"$launcherVbs`"" -WindowStyle Hidden
    }

    $syncOk = $false
    $printOk = $false
    $detectedPrinter = ""
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 350
        if (-not $syncOk) {
            try {
                $r1 = Invoke-RestMethod -Uri "http://127.0.0.1:$syncPort/api/ping" -TimeoutSec 1 -ErrorAction Stop
                if ($r1 -and $r1.ok -and $r1.serverId -eq $serverId -and $r1.version -eq $serverVersion -and $r1.labelBridge -and $r1.analyticsBridge) { $syncOk = $true }
            } catch {}
        }
        if (-not $printOk) {
            try {
                $r2 = Invoke-RestMethod -Uri "http://127.0.0.1:$printPort/status" -TimeoutSec 1 -ErrorAction Stop
                if ($r2 -and $r2.status -eq "online" -and $r2.version -eq $serverVersion) {
                    $printOk = $true
                    $detectedPrinter = $r2.config.printer
                }
            } catch {}
        }
        if ($syncOk -and $printOk) { break }
    }

    Write-Host ""
    if ($syncOk -and $printOk) {
        Write-Host "==============================================================" -ForegroundColor Green
        Write-Host "  [OK] Pharmacy Unified Server is RUNNING IN BACKGROUND!" -ForegroundColor Green
        Write-Host "  - Financial & POS Sync : http://localhost:$syncPort" -ForegroundColor White
        Write-Host "  - Label Print Service  : http://localhost:$printPort" -ForegroundColor White
        Write-Host "  - Stocktake LAN Hub    : Port $lanStocktakePort (Wi-Fi Android App)" -ForegroundColor White
        Write-Host "  - Active Printer       : $detectedPrinter" -ForegroundColor Cyan
        Write-Host "  - Database Folder      : $resolvedDataDir" -ForegroundColor Cyan
        Write-Host "  - System Tray Icon     : Active next to Windows Clock" -ForegroundColor Green
        Write-Host "  - Windows Auto-Start   : ENABLED" -ForegroundColor Green
        Write-Host "==============================================================" -ForegroundColor Green
        Write-Host "You can close this window safely. Use the Tray Icon anytime." -ForegroundColor Green
        Start-Sleep -Seconds 4
    } else {
        Write-Host "[WARN] Background launch pending (Sync=$syncOk, Print=$printOk). Check Tray icon or port conflicts." -ForegroundColor Yellow
        Start-Sleep -Seconds 4
    }
    exit
}

# -----------------------------------------------------------
# MODE 2: BACKGROUND UNIFIED DAEMON + SYSTEM TRAY (PFS_UNIFIED_DAEMON=1)
# -----------------------------------------------------------
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()

$DataDir = $env:PFS_DATA_DIR
if ([string]::IsNullOrWhiteSpace($DataDir) -and (Test-Path $configFile)) {
    try {
        $cfg = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($cfg -and $cfg.dataDir) { $DataDir = [string]$cfg.dataDir }
    } catch {}
}
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $DataDir = Join-Path $cfgDir "PharmacyData"
}
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }

$DbFile = Join-Path $DataDir "pharmacy_db.json"
$DbTmpFile = Join-Path $DataDir "pharmacy_db.tmp.json"
$DbBackupFile = Join-Path $DataDir "pharmacy_db.backup.json"
$PosSessionFile = Join-Path $DataDir "pos_sessions.json"
$PosSessionTmpFile = Join-Path $DataDir "pos_sessions.tmp.json"
$LabelRecipesFile = Join-Path $DataDir "label_recipes.json"
$LabelRecipesTmpFile = Join-Path $DataDir "label_recipes.tmp.json"
$LabelRecipesBackupFile = Join-Path $DataDir "label_recipes.backup.json"
$LabelCatalogFile = Join-Path $DataDir "label_catalog.json"
$LabelCatalogTmpFile = Join-Path $DataDir "label_catalog.tmp.json"
$AnalyticsSnapshotFile = Join-Path $DataDir "analytics_snapshot.json"
$AnalyticsSnapshotTmpFile = Join-Path $DataDir "analytics_snapshot.tmp.json"
$AnalyticsSnapshotBackupFile = Join-Path $DataDir "analytics_snapshot.backup.json"
$AnalyticsMetaFile = Join-Path $DataDir "analytics_snapshot.meta.json"
$AnalyticsMetaTmpFile = Join-Path $DataDir "analytics_snapshot.meta.tmp.json"
$AnalyticsStateFile = Join-Path $DataDir "analytics_state.json"
$AnalyticsStateTmpFile = Join-Path $DataDir "analytics_state.tmp.json"

function Get-InstalledPrinters {
    $list = New-Object System.Collections.Generic.List[string]
    try {
        foreach ($p in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters) {
            [void]$list.Add([string]$p)
        }
    } catch {}
    Write-Output $list -NoEnumerate
}

function Get-StartupPrinter {
    $installed = Get-InstalledPrinters
    if (Test-Path $configFile) {
        try {
            $cfg = Get-Content $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cfg.printer -and ($installed -contains $cfg.printer)) { return [string]$cfg.printer }
        } catch {}
    }
    foreach ($p in $installed) {
        if ($p -match "Zebra|ZDesigner|ZD2|ZD4|Xprinter|XP-|TSC|Bixolon|Honeywell|Intermec|Godex|DYMO|Label|Thermal|Barcode") { return [string]$p }
    }
    try {
        $ps = New-Object System.Drawing.Printing.PrinterSettings
        if ($ps.PrinterName) { return [string]$ps.PrinterName }
    } catch {}
    if ($installed.Count -gt 0) { return [string]$installed[0] }
    return ""
}

function Save-ConfigPrinter([string]$name) {
    try {
        $json = (@{ serverId = $serverId; version = $serverVersion; printer = $name; dataDir = $DataDir } | ConvertTo-Json)
        [System.IO.File]::WriteAllText($configFile, $json, $utf8NoBom)
    } catch {}
}

$script:selectedPrinter = Get-StartupPrinter
$script:keepRunning = $true

$rawCode = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public class AhlRawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDatatype;
    }
    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
    public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
    [DllImport("winspool.Drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
    [DllImport("winspool.Drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);
    public static bool Send(string printer, byte[] bytes) {
        IntPtr h; bool ok = false;
        DOCINFOA di = new DOCINFOA(); di.pDocName = "AHL Label"; di.pDatatype = "RAW";
        if (OpenPrinter(printer, out h, IntPtr.Zero)) {
            if (StartDocPrinter(h, 1, di)) {
                if (StartPagePrinter(h)) {
                    IntPtr p = Marshal.AllocCoTaskMem(bytes.Length);
                    Marshal.Copy(bytes, 0, p, bytes.Length);
                    int w; ok = WritePrinter(h, p, bytes.Length, out w);
                    Marshal.FreeCoTaskMem(p);
                    EndPagePrinter(h);
                }
                EndDocPrinter(h);
            }
            ClosePrinter(h);
        }
        return ok;
    }

    public static RectangleF[] ImageToBlackRects(Image src, float pageW, float pageH) {
        int w = Math.Max(1, src.Width);
        int h = Math.Max(1, src.Height);
        using (Bitmap dst = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
            using (Graphics g = Graphics.FromImage(dst)) {
                g.Clear(Color.White);
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                g.DrawImage(src, new Rectangle(0, 0, w, h));
            }
            Rectangle rect = new Rectangle(0, 0, w, h);
            BitmapData bd = dst.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try {
                int stride = Math.Abs(bd.Stride);
                int bytes = stride * h;
                byte[] buf = new byte[bytes];
                Marshal.Copy(bd.Scan0, buf, 0, bytes);
                long blackCount = 0;
                long totalPixels = (long)w * (long)h;
                bool[] isBlack = new bool[w * h];
                for (int y = 0; y < h; y++) {
                    int row = y * stride;
                    int rowOff = y * w;
                    for (int x = 0; x < w; x++) {
                        int idx = row + x * 3;
                        int b = buf[idx];
                        int gr = buf[idx + 1];
                        int r = buf[idx + 2];
                        int lum = (r * 299 + gr * 587 + b * 114) / 1000;
                        if (lum < 190) {
                            isBlack[rowOff + x] = true;
                            blackCount++;
                        }
                    }
                }
                bool invert = (totalPixels > 0 && blackCount > (totalPixels * 65) / 100);
                float sx = pageW / (float)w;
                float sy = pageH / (float)h;
                List<RectangleF> rects = new List<RectangleF>(4096);
                Dictionary<long, int> activeRuns = new Dictionary<long, int>();
                for (int y = 0; y < h; y++) {
                    Dictionary<long, int> nextRuns = new Dictionary<long, int>();
                    int rowOff = y * w;
                    int x = 0;
                    while (x < w) {
                        bool blk = isBlack[rowOff + x] ^ invert;
                        if (!blk) { x++; continue; }
                        int xStart = x;
                        while (x < w && (isBlack[rowOff + x] ^ invert)) { x++; }
                        int runLen = x - xStart;
                        long key = ((long)xStart << 32) | (uint)runLen;
                        if (activeRuns.ContainsKey(key)) {
                            nextRuns[key] = activeRuns[key];
                            activeRuns.Remove(key);
                        } else {
                            nextRuns[key] = y;
                        }
                    }
                    foreach (var kv in activeRuns) {
                        int xs = (int)(kv.Key >> 32);
                        int rl = (int)(uint)kv.Key;
                        int yStart = kv.Value;
                        int yLen = y - yStart;
                        rects.Add(new RectangleF(xs * sx, yStart * sy, rl * sx, yLen * sy));
                    }
                    activeRuns = nextRuns;
                }
                foreach (var kv in activeRuns) {
                    int xs = (int)(kv.Key >> 32);
                    int rl = (int)(uint)kv.Key;
                    int yStart = kv.Value;
                    int yLen = h - yStart;
                    rects.Add(new RectangleF(xs * sx, yStart * sy, rl * sx, yLen * sy));
                }
                return rects.ToArray();
            } finally {
                dst.UnlockBits(bd);
            }
        }
    }
}
"@
try { Add-Type -TypeDefinition $rawCode -ReferencedAssemblies System.Drawing -ErrorAction SilentlyContinue } catch {}

function Get-LocalLanIPv4Addresses {
    $preferred = New-Object System.Collections.Generic.List[string]
    $fallback = New-Object System.Collections.Generic.List[string]
    try {
        $nics = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
        foreach ($nic in $nics) {
            if ($nic.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) { continue }
            if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) { continue }
            if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Tunnel) { continue }
            $desc = ($nic.Name + " " + $nic.Description).ToLowerInvariant()
            $isVirtual = ($desc -match "vethernet|hyper-v|wsl|vmware|virtualbox|vbox|loopback|teredo|isatap|tailscale|zerotier|wireguard|bluetooth")
            $ipProps = $nic.GetIPProperties()
            foreach ($ua in $ipProps.UnicastAddresses) {
                if ($ua.Address.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) { continue }
                $ipStr = $ua.Address.ToString()
                if ($ipStr.StartsWith("127.") -or $ipStr.StartsWith("169.254.")) { continue }
                if ($isVirtual) {
                    if (-not $fallback.Contains($ipStr)) { [void]$fallback.Add($ipStr) }
                } else {
                    if (-not $preferred.Contains($ipStr)) { [void]$preferred.Add($ipStr) }
                }
            }
        }
    } catch {}
    $out = New-Object System.Collections.Generic.List[string]
    foreach ($x in $preferred) { [void]$out.Add($x) }
    foreach ($x in $fallback) { if (-not $out.Contains($x)) { [void]$out.Add($x) } }
    Write-Output $out.ToArray() -NoEnumerate
}

$lanHubCode = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public class PharPlusLanHub {
    private static readonly object _sync = new object();
    private static TcpListener _listener = null;
    private static Thread _acceptThread = null;
    private static volatile bool _running = false;
    private static int _port = 8085;
    private static string[] _lanIps = new string[0];
    private static string _stateFile = "";
    private static string _serverVersion = "3.6.0";

    private static string _sessionId = "";
    private static string _roomCode = "";
    private static string _title = "";
    private static string _branchName = "";
    private static string _currencyCode = "SAR";
    private static bool _blindCount = false;
    private static string _catalogSig = "";
    private static long _catalogVersion = 0;
    private static long _stateVersion = 0;
    private static long _eventsSeq = 0;

    private static ArrayList _sections = new ArrayList();
    private static ArrayList _products = new ArrayList();
    private static Dictionary<string, object> _records = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
    private static ArrayList _events = new ArrayList();
    private static HashSet<string> _seenEventIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, Dictionary<string, object>> _phones = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, Dictionary<string, object>> _lookupRequests = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
    private static Dictionary<string, Dictionary<string, object>> _lookupResults = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);

    private static JavaScriptSerializer NewSer() {
        JavaScriptSerializer s = new JavaScriptSerializer();
        s.MaxJsonLength = 67108864;
        return s;
    }

    private static long NowMs() {
        return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
    }

    private static string StrVal(IDictionary d, string key, string defVal) {
        if (d == null || !d.Contains(key) || d[key] == null) return defVal;
        return Convert.ToString(d[key], CultureInfo.InvariantCulture) ?? defVal;
    }

    private static bool BoolVal(IDictionary d, string key, bool defVal) {
        if (d == null || !d.Contains(key) || d[key] == null) return defVal;
        object v = d[key];
        if (v is bool) return (bool)v;
        bool b;
        if (bool.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), out b)) return b;
        return defVal;
    }

    private static double DblVal(IDictionary d, string key, double defVal) {
        if (d == null || !d.Contains(key) || d[key] == null) return defVal;
        double val;
        if (double.TryParse(Convert.ToString(d[key], CultureInfo.InvariantCulture), NumberStyles.Any, CultureInfo.InvariantCulture, out val)) return val;
        return defVal;
    }

    private static long LongVal(IDictionary d, string key, long defVal) {
        if (d == null || !d.Contains(key) || d[key] == null) return defVal;
        long val;
        if (long.TryParse(Convert.ToString(d[key], CultureInfo.InvariantCulture), NumberStyles.Any, CultureInfo.InvariantCulture, out val)) return val;
        return defVal;
    }

    private static Dictionary<string, string> ParseQuery(string query) {
        Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrEmpty(query)) return map;
        string q = query.StartsWith("?") ? query.Substring(1) : query;
        string[] parts = q.Split('&');
        for (int i = 0; i < parts.Length; i++) {
            string p = parts[i];
            if (string.IsNullOrEmpty(p)) continue;
            int eq = p.IndexOf('=');
            if (eq >= 0) {
                string k = Uri.UnescapeDataString(p.Substring(0, eq).Replace("+", " "));
                string v = Uri.UnescapeDataString(p.Substring(eq + 1).Replace("+", " "));
                map[k] = v;
            } else {
                map[Uri.UnescapeDataString(p.Replace("+", " "))] = "";
            }
        }
        return map;
    }

    public static void Start(int port, string[] lanIps, string stateFile, string version) {
        Stop();
        lock (_sync) {
            _port = port > 0 ? port : 8085;
            _lanIps = lanIps ?? new string[0];
            _stateFile = stateFile ?? "";
            if (!string.IsNullOrEmpty(version)) _serverVersion = version;
            _running = true;
        }
        LoadStateFromDisk();
        try {
            _listener = new TcpListener(IPAddress.Any, _port);
            _listener.Server.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _listener.Start(64);
            _acceptThread = new Thread(AcceptLoop);
            _acceptThread.IsBackground = true;
            _acceptThread.Start();
        } catch {
            _running = false;
            try { if (_listener != null) _listener.Stop(); } catch {}
            _listener = null;
        }
    }

    public static void UpdateLanIps(string[] lanIps) {
        lock (_sync) {
            _lanIps = lanIps ?? new string[0];
        }
    }

    public static void Stop() {
        _running = false;
        try { if (_listener != null) _listener.Stop(); } catch {}
        _listener = null;
    }

    private static void LoadStateFromDisk() {
        try {
            if (string.IsNullOrEmpty(_stateFile) || !File.Exists(_stateFile)) return;
            string raw = File.ReadAllText(_stateFile, Encoding.UTF8);
            if (string.IsNullOrWhiteSpace(raw)) return;
            Dictionary<string, object> d = NewSer().DeserializeObject(raw) as Dictionary<string, object>;
            if (d == null) return;
            lock (_sync) {
                _sessionId = StrVal(d, "sessionId", "");
                _roomCode = StrVal(d, "roomCode", "");
                _title = StrVal(d, "title", "");
                _branchName = StrVal(d, "branchName", "");
                _currencyCode = StrVal(d, "currencyCode", "SAR");
                _blindCount = BoolVal(d, "blindCount", false);
                _catalogSig = StrVal(d, "catalogSig", "");
                _catalogVersion = LongVal(d, "catalogVersion", 0);
                _stateVersion = LongVal(d, "stateVersion", 0);
                _eventsSeq = LongVal(d, "eventsSeq", 0);
                if (d.ContainsKey("sections") && d["sections"] is IList) _sections = new ArrayList((IList)d["sections"]);
                if (d.ContainsKey("products") && d["products"] is IList) _products = new ArrayList((IList)d["products"]);
                if (d.ContainsKey("records") && d["records"] is Dictionary<string, object>) _records = (Dictionary<string, object>)d["records"];
            }
        } catch {}
    }

    private static void SaveStateToDiskLocked() {
        if (string.IsNullOrEmpty(_stateFile)) return;
        try {
            Dictionary<string, object> snapshot = new Dictionary<string, object>();
            snapshot["updatedAt"] = NowMs();
            snapshot["sessionId"] = _sessionId;
            snapshot["roomCode"] = _roomCode;
            snapshot["title"] = _title;
            snapshot["branchName"] = _branchName;
            snapshot["currencyCode"] = _currencyCode;
            snapshot["blindCount"] = _blindCount;
            snapshot["catalogSig"] = _catalogSig;
            snapshot["catalogVersion"] = _catalogVersion;
            snapshot["stateVersion"] = _stateVersion;
            snapshot["eventsSeq"] = _eventsSeq;
            snapshot["sections"] = _sections;
            snapshot["products"] = _products;
            snapshot["records"] = _records;
            string json = NewSer().Serialize(snapshot);
            string tmp = _stateFile + ".tmp";
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            if (File.Exists(_stateFile)) File.Delete(_stateFile);
            File.Move(tmp, _stateFile);
        } catch {}
    }

    private static void AcceptLoop() {
        while (_running && _listener != null) {
            try {
                TcpClient client = _listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(HandleClientWorkItem, client);
            } catch {
                if (!_running) break;
                Thread.Sleep(30);
            }
        }
    }

    private static void HandleClientWorkItem(object state) {
        TcpClient client = state as TcpClient;
        if (client == null) return;
        try {
            client.ReceiveTimeout = 15000;
            client.SendTimeout = 15000;
            client.NoDelay = true;
            using (NetworkStream ns = client.GetStream()) {
                ProcessTcpHttp(ns);
            }
        } catch {
        } finally {
            try { client.Close(); } catch {}
        }
    }

    private static int FindHeaderEnd(byte[] buf, int len) {
        for (int i = 0; i <= len - 4; i++) {
            if (buf[i] == 13 && buf[i + 1] == 10 && buf[i + 2] == 13 && buf[i + 3] == 10) return i;
        }
        return -1;
    }

    private static void ProcessTcpHttp(NetworkStream ns) {
        MemoryStream headerMem = new MemoryStream();
        byte[] tmp = new byte[8192];
        int headerEnd = -1;
        while (true) {
            int n = ns.Read(tmp, 0, tmp.Length);
            if (n <= 0) break;
            headerMem.Write(tmp, 0, n);
            byte[] cur = headerMem.GetBuffer();
            int curLen = (int)headerMem.Length;
            headerEnd = FindHeaderEnd(cur, curLen);
            if (headerEnd >= 0) break;
            if (curLen > 65536) {
                SendTcpResponse(ns, 431, "{\"ok\":false,\"error\":\"Headers too large\"}");
                return;
            }
        }
        if (headerEnd < 0) return;

        byte[] allInitial = headerMem.ToArray();
        string headerText = Encoding.ASCII.GetString(allInitial, 0, headerEnd);
        string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
        if (lines.Length == 0) return;
        string[] reqLine = lines[0].Split(' ');
        if (reqLine.Length < 2) return;
        string method = reqLine[0].Trim().ToUpperInvariant();
        string rawTarget = reqLine[1].Trim();

        int qIdx = rawTarget.IndexOf('?');
        string path = qIdx >= 0 ? rawTarget.Substring(0, qIdx) : rawTarget;
        string query = qIdx >= 0 ? rawTarget.Substring(qIdx) : "";
        path = Uri.UnescapeDataString(path).ToLowerInvariant();

        int contentLength = 0;
        bool isChunked = false;
        for (int i = 1; i < lines.Length; i++) {
            int col = lines[i].IndexOf(':');
            if (col <= 0) continue;
            string hName = lines[i].Substring(0, col).Trim().ToLowerInvariant();
            string hVal = lines[i].Substring(col + 1).Trim();
            if (hName == "content-length") int.TryParse(hVal, out contentLength);
            else if (hName == "transfer-encoding" && hVal.ToLowerInvariant().IndexOf("chunked") >= 0) isChunked = true;
        }

        if (method == "OPTIONS") {
            SendTcpResponse(ns, 204, "");
            return;
        }

        string body = "";
        int bodyStart = headerEnd + 4;
        int alreadyBodyLen = allInitial.Length - bodyStart;
        if (isChunked) {
            MemoryStream rawChunkStream = new MemoryStream();
            if (alreadyBodyLen > 0) rawChunkStream.Write(allInitial, bodyStart, alreadyBodyLen);
            byte[] decoded = ReadChunkedBody(ns, rawChunkStream);
            body = Encoding.UTF8.GetString(decoded);
        } else if (contentLength > 0) {
            if (contentLength > 52428800) {
                SendTcpResponse(ns, 413, "{\"ok\":false,\"error\":\"Payload too large\"}");
                return;
            }
            byte[] bodyBytes = new byte[contentLength];
            int copied = Math.Min(alreadyBodyLen, contentLength);
            if (copied > 0) Buffer.BlockCopy(allInitial, bodyStart, bodyBytes, 0, copied);
            while (copied < contentLength) {
                int r = ns.Read(bodyBytes, copied, contentLength - copied);
                if (r <= 0) break;
                copied += r;
            }
            body = Encoding.UTF8.GetString(bodyBytes, 0, copied);
        }

        int statusCode;
        string respJson = HandleApi(method, path, query, body, out statusCode);
        SendTcpResponse(ns, statusCode, respJson);
    }

    private static byte[] ReadChunkedBody(NetworkStream ns, MemoryStream buf) {
        MemoryStream outMs = new MemoryStream();
        byte[] ioTmp = new byte[4096];
        int pos = 0;
        while (true) {
            byte[] data = buf.ToArray();
            int crlf = -1;
            for (int i = pos; i <= data.Length - 2; i++) {
                if (data[i] == 13 && data[i + 1] == 10) { crlf = i; break; }
            }
            if (crlf < 0) {
                int n = ns.Read(ioTmp, 0, ioTmp.Length);
                if (n <= 0) break;
                buf.Seek(0, SeekOrigin.End);
                buf.Write(ioTmp, 0, n);
                continue;
            }
            string sizeHex = Encoding.ASCII.GetString(data, pos, crlf - pos).Split(';')[0].Trim();
            int chunkSize = 0;
            if (!int.TryParse(sizeHex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out chunkSize) || chunkSize <= 0) break;
            int needEnd = crlf + 2 + chunkSize + 2;
            while (buf.Length < needEnd) {
                int n = ns.Read(ioTmp, 0, ioTmp.Length);
                if (n <= 0) break;
                buf.Seek(0, SeekOrigin.End);
                buf.Write(ioTmp, 0, n);
            }
            data = buf.ToArray();
            if (data.Length < crlf + 2 + chunkSize) break;
            outMs.Write(data, crlf + 2, chunkSize);
            pos = Math.Min(data.Length, crlf + 2 + chunkSize + 2);
        }
        return outMs.ToArray();
    }

    private static void SendTcpResponse(NetworkStream ns, int statusCode, string jsonBody) {
        string reason = statusCode == 200 ? "OK" : (statusCode == 204 ? "No Content" : (statusCode == 401 ? "Unauthorized" : (statusCode == 403 ? "Forbidden" : (statusCode == 404 ? "Not Found" : "Bad Request"))));
        byte[] bodyBytes = string.IsNullOrEmpty(jsonBody) ? new byte[0] : Encoding.UTF8.GetBytes(jsonBody);
        StringBuilder sb = new StringBuilder();
        sb.Append("HTTP/1.1 ").Append(statusCode).Append(' ').Append(reason).Append("\r\n");
        sb.Append("Access-Control-Allow-Origin: *\r\n");
        sb.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        sb.Append("Access-Control-Allow-Headers: Content-Type, Access-Control-Request-Private-Network, Authorization, X-Requested-With\r\n");
        sb.Append("Access-Control-Allow-Private-Network: true\r\n");
        sb.Append("Cache-Control: no-store, no-cache, must-revalidate\r\n");
        sb.Append("Connection: close\r\n");
        if (statusCode != 204) {
            sb.Append("Content-Type: application/json; charset=utf-8\r\n");
        }
        sb.Append("Content-Length: ").Append(bodyBytes.Length).Append("\r\n\r\n");
        byte[] headBytes = Encoding.ASCII.GetBytes(sb.ToString());
        ns.Write(headBytes, 0, headBytes.Length);
        if (bodyBytes.Length > 0) ns.Write(bodyBytes, 0, bodyBytes.Length);
        ns.Flush();
    }

    private static void ApplyOptimisticCommitLocked(string productKey, string sectionId, string mode, double qty, bool lockAfter, bool unlockFirst) {
        if (string.IsNullOrEmpty(productKey) || string.IsNullOrEmpty(sectionId)) return;
        Dictionary<string, object> rec = null;
        if (_records.ContainsKey(productKey) && _records[productKey] is Dictionary<string, object>) {
            rec = (Dictionary<string, object>)_records[productKey];
        } else {
            rec = new Dictionary<string, object>();
            rec["sc"] = new Dictionary<string, object>();
            rec["ls"] = new Dictionary<string, object>();
            rec["lk"] = false;
            _records[productKey] = rec;
        }
        Dictionary<string, object> sc = rec.ContainsKey("sc") && rec["sc"] is Dictionary<string, object>
            ? (Dictionary<string, object>)rec["sc"]
            : new Dictionary<string, object>();
        rec["sc"] = sc;

        Dictionary<string, object> ls = rec.ContainsKey("ls") && rec["ls"] is Dictionary<string, object>
            ? (Dictionary<string, object>)rec["ls"]
            : new Dictionary<string, object>();
        rec["ls"] = ls;

        double prev = DblVal(sc, sectionId, 0.0);
        double next = (mode == "add") ? (prev + qty) : qty;
        if (next < 0) next = 0;
        next = Math.Round(next * 1000.0) / 1000.0;
        sc[sectionId] = next;

        if (lockAfter) ls[sectionId] = true;
        else if (unlockFirst) ls[sectionId] = false;
        rec["u"] = 1;
    }

    private static void TouchPhoneLocked(string deviceId, string deviceName, string sectionId, string sectionName, int addScans) {
        if (string.IsNullOrEmpty(deviceId)) return;
        long now = NowMs();
        Dictionary<string, object> ph;
        if (!_phones.TryGetValue(deviceId, out ph)) {
            ph = new Dictionary<string, object>();
            ph["deviceId"] = deviceId;
            ph["connectedAt"] = now;
            ph["scanCount"] = 0;
            ph["revoked"] = false;
            ph["transport"] = "lan_app";
            _phones[deviceId] = ph;
        }
        if (!string.IsNullOrEmpty(deviceName)) ph["deviceName"] = deviceName;
        if (!ph.ContainsKey("deviceName") || string.IsNullOrEmpty(StrVal(ph, "deviceName", ""))) ph["deviceName"] = "Android Scanner";
        if (!string.IsNullOrEmpty(sectionId)) ph["sectionId"] = sectionId;
        if (!string.IsNullOrEmpty(sectionName)) ph["sectionName"] = sectionName;
        ph["lastSeenAt"] = now;
        if (addScans > 0) {
            int curScans = (int)LongVal(ph, "scanCount", 0);
            ph["scanCount"] = curScans + addScans;
        }
    }

    private static ArrayList CloneProductsForPhoneLocked() {
        if (!_blindCount) return _products;
        ArrayList masked = new ArrayList(_products.Count);
        for (int i = 0; i < _products.Count; i++) {
            Dictionary<string, object> p = _products[i] as Dictionary<string, object>;
            if (p == null) continue;
            Dictionary<string, object> copy = new Dictionary<string, object>(p);
            copy["st"] = 0;
            masked.Add(copy);
        }
        return masked;
    }

    public static string HandleApi(string method, string path, string query, string body, out int statusCode) {
        statusCode = 200;
        JavaScriptSerializer ser = NewSer();
        Dictionary<string, string> qs = ParseQuery(query);
        string normPath = (path ?? "").Trim().ToLowerInvariant();
        if (normPath.Length > 1 && normPath.EndsWith("/")) normPath = normPath.Substring(0, normPath.Length - 1);

        try {
            if (method == "GET" && (normPath == "/api/stocktake/ping" || normPath == "/api/ping")) {
                lock (_sync) {
                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["serverId"] = "pharmacy-unified-server";
                    r["version"] = _serverVersion;
                    r["unified"] = true;
                    r["stocktakeLanBridge"] = true;
                    r["lanPort"] = _port;
                    r["lanIps"] = _lanIps;
                    r["hasSession"] = !string.IsNullOrEmpty(_sessionId);
                    r["sessionId"] = _sessionId;
                    r["roomCode"] = _roomCode;
                    r["title"] = _title;
                    r["branchName"] = _branchName;
                    r["catalogVersion"] = _catalogVersion;
                    r["stateVersion"] = _stateVersion;
                    r["eventsSeq"] = _eventsSeq;
                    r["blindCount"] = _blindCount;
                    r["productsCount"] = _products.Count;
                    return ser.Serialize(r);
                }
            }

            if (method == "POST" && normPath == "/api/stocktake/host-sync") {
                Dictionary<string, object> d = ser.DeserializeObject(string.IsNullOrWhiteSpace(body) ? "{}" : body) as Dictionary<string, object>;
                if (d == null) { statusCode = 400; return "{\"ok\":false,\"error\":\"Invalid JSON\"}"; }
                lock (_sync) {
                    string inSessionId = StrVal(d, "sessionId", _sessionId);
                    if (inSessionId != _sessionId) {
                        _sessionId = inSessionId;
                        _events.Clear();
                        _seenEventIds.Clear();
                        _lookupRequests.Clear();
                        _lookupResults.Clear();
                        _stateVersion++;
                    }
                    if (d.ContainsKey("roomCode")) _roomCode = StrVal(d, "roomCode", _roomCode);
                    if (d.ContainsKey("title")) _title = StrVal(d, "title", _title);
                    if (d.ContainsKey("branchName")) _branchName = StrVal(d, "branchName", _branchName);
                    if (d.ContainsKey("currencyCode")) _currencyCode = StrVal(d, "currencyCode", _currencyCode);
                    bool newBlind = BoolVal(d, "blindCount", _blindCount);
                    if (newBlind != _blindCount) {
                        _blindCount = newBlind;
                        _catalogVersion++;
                        _stateVersion++;
                    }
                    if (d.ContainsKey("sections") && d["sections"] is IList) {
                        _sections = new ArrayList((IList)d["sections"]);
                    }

                    string inSig = StrVal(d, "catalogSig", "");
                    bool hasProducts = d.ContainsKey("products") && d["products"] is IList;
                    bool needCatalog = false;
                    if (hasProducts) {
                        _products = new ArrayList((IList)d["products"]);
                        _catalogSig = inSig;
                        _catalogVersion++;
                        _stateVersion++;
                    } else if (_products.Count == 0 || (!string.IsNullOrEmpty(inSig) && _catalogSig != inSig)) {
                        needCatalog = true;
                    }

                    long ackSeq = LongVal(d, "ackSeq", _eventsSeq);
                    if (d.ContainsKey("records") && d["records"] is Dictionary<string, object>) {
                        _records = (Dictionary<string, object>)d["records"];
                        for (int i = 0; i < _events.Count; i++) {
                            Dictionary<string, object> ev = _events[i] as Dictionary<string, object>;
                            if (ev == null) continue;
                            long evSeq = LongVal(ev, "seq", 0);
                            if (evSeq > ackSeq && StrVal(ev, "type", "") == "COMMIT_COUNT") {
                                ApplyOptimisticCommitLocked(
                                    StrVal(ev, "productKey", ""),
                                    StrVal(ev, "sectionId", ""),
                                    StrVal(ev, "mode", "set"),
                                    DblVal(ev, "qty", 0),
                                    BoolVal(ev, "lock", false),
                                    BoolVal(ev, "unlockFirst", false)
                                );
                            }
                        }
                        _stateVersion++;
                    }

                    SaveStateToDiskLocked();

                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["needCatalog"] = needCatalog;
                    r["catalogVersion"] = _catalogVersion;
                    r["stateVersion"] = _stateVersion;
                    r["eventsSeq"] = _eventsSeq;
                    r["lanPort"] = _port;
                    r["lanIps"] = _lanIps;
                    return ser.Serialize(r);
                }
            }

            if (method == "GET" && normPath == "/api/stocktake/bootstrap") {
                string token = qs.ContainsKey("token") ? qs["token"] : "";
                string deviceId = qs.ContainsKey("deviceId") ? qs["deviceId"] : "";
                string deviceName = qs.ContainsKey("deviceName") ? qs["deviceName"] : "Android Scanner";
                string sectionId = qs.ContainsKey("sectionId") ? qs["sectionId"] : "";
                string sectionName = qs.ContainsKey("sectionName") ? qs["sectionName"] : "";

                lock (_sync) {
                    if (string.IsNullOrEmpty(_sessionId)) {
                        statusCode = 404;
                        return "{\"ok\":false,\"error\":\"No active stocktake session on PC\"}";
                    }
                    if (!string.IsNullOrEmpty(_roomCode) && token != _roomCode) {
                        statusCode = 401;
                        return "{\"ok\":false,\"error\":\"Invalid pairing code\"}";
                    }
                    if (!string.IsNullOrEmpty(deviceId)) {
                        Dictionary<string, object> existing;
                        if (_phones.TryGetValue(deviceId, out existing)) existing["revoked"] = false;
                        TouchPhoneLocked(deviceId, deviceName, sectionId, sectionName, 0);
                    }
                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["sessionId"] = _sessionId;
                    r["title"] = _title;
                    r["branchName"] = _branchName;
                    r["currencyCode"] = _currencyCode;
                    r["blindCount"] = _blindCount;
                    r["catalogVersion"] = _catalogVersion;
                    r["stateVersion"] = _stateVersion;
                    r["sections"] = _sections;
                    r["products"] = CloneProductsForPhoneLocked();
                    r["records"] = _records;
                    return ser.Serialize(r);
                }
            }

            if (method == "GET" && normPath == "/api/stocktake/state") {
                string token = qs.ContainsKey("token") ? qs["token"] : "";
                string deviceId = qs.ContainsKey("deviceId") ? qs["deviceId"] : "";
                string deviceName = qs.ContainsKey("deviceName") ? qs["deviceName"] : "";
                string sectionId = qs.ContainsKey("sectionId") ? qs["sectionId"] : "";
                string sectionName = qs.ContainsKey("sectionName") ? qs["sectionName"] : "";
                long sinceVer = 0;
                if (qs.ContainsKey("sinceVersion")) long.TryParse(qs["sinceVersion"], out sinceVer);

                lock (_sync) {
                    if (!string.IsNullOrEmpty(_roomCode) && token != _roomCode) {
                        statusCode = 401;
                        return "{\"ok\":false,\"error\":\"Invalid pairing code\"}";
                    }
                    Dictionary<string, object> ph;
                    if (!string.IsNullOrEmpty(deviceId) && _phones.TryGetValue(deviceId, out ph) && BoolVal(ph, "revoked", false)) {
                        statusCode = 403;
                        return "{\"ok\":false,\"revoked\":true,\"error\":\"Disconnected by PC\"}";
                    }
                    if (!string.IsNullOrEmpty(deviceId)) {
                        TouchPhoneLocked(deviceId, deviceName, sectionId, sectionName, 0);
                    }
                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["catalogVersion"] = _catalogVersion;
                    r["stateVersion"] = _stateVersion;
                    r["blindCount"] = _blindCount;
                    r["sessionId"] = _sessionId;
                    if (sinceVer == _stateVersion && sinceVer > 0) {
                        r["unchanged"] = true;
                    } else {
                        r["unchanged"] = false;
                        r["sections"] = _sections;
                        r["records"] = _records;
                    }
                    return ser.Serialize(r);
                }
            }

            if (method == "POST" && normPath == "/api/stocktake/commit") {
                Dictionary<string, object> d = ser.DeserializeObject(string.IsNullOrWhiteSpace(body) ? "{}" : body) as Dictionary<string, object>;
                if (d == null) { statusCode = 400; return "{\"ok\":false,\"error\":\"Invalid JSON\"}"; }
                string token = StrVal(d, "token", "");
                string deviceId = StrVal(d, "deviceId", "");
                string deviceName = StrVal(d, "deviceName", "Android Scanner");
                string eventId = StrVal(d, "eventId", Guid.NewGuid().ToString("N"));
                string sectionId = StrVal(d, "sectionId", "");
                string sectionName = StrVal(d, "sectionName", "");

                lock (_sync) {
                    if (!string.IsNullOrEmpty(_roomCode) && token != _roomCode) {
                        statusCode = 401;
                        return "{\"ok\":false,\"error\":\"Invalid pairing code\"}";
                    }
                    Dictionary<string, object> ph;
                    if (!string.IsNullOrEmpty(deviceId) && _phones.TryGetValue(deviceId, out ph) && BoolVal(ph, "revoked", false)) {
                        statusCode = 403;
                        return "{\"ok\":false,\"revoked\":true,\"error\":\"Disconnected by PC\"}";
                    }
                    if (_seenEventIds.Contains(eventId)) {
                        TouchPhoneLocked(deviceId, deviceName, sectionId, sectionName, 0);
                        Dictionary<string, object> dup = new Dictionary<string, object>();
                        dup["ok"] = true;
                        dup["duplicate"] = true;
                        dup["seq"] = _eventsSeq;
                        dup["eventId"] = eventId;
                        dup["stateVersion"] = _stateVersion;
                        return ser.Serialize(dup);
                    }
                    _seenEventIds.Add(eventId);
                    _eventsSeq++;
                    string productKey = StrVal(d, "productKey", "");
                    string mode = StrVal(d, "mode", "set");
                    double qty = DblVal(d, "qty", 0);
                    bool lockAfter = BoolVal(d, "lock", true);
                    bool unlockFirst = BoolVal(d, "unlockFirst", false);

                    Dictionary<string, object> ev = new Dictionary<string, object>();
                    ev["seq"] = _eventsSeq;
                    ev["type"] = "COMMIT_COUNT";
                    ev["eventId"] = eventId;
                    ev["createdAt"] = NowMs();
                    ev["deviceId"] = deviceId;
                    ev["deviceName"] = deviceName;
                    ev["productKey"] = productKey;
                    ev["rawCode"] = StrVal(d, "rawCode", "");
                    ev["parsedCode"] = StrVal(d, "parsedCode", "");
                    ev["sectionId"] = sectionId;
                    ev["mode"] = mode;
                    ev["qty"] = qty;
                    ev["lock"] = lockAfter;
                    ev["unlockFirst"] = unlockFirst;
                    ev["customName"] = StrVal(d, "customName", "");
                    _events.Add(ev);
                    if (_events.Count > 2000) _events.RemoveAt(0);

                    ApplyOptimisticCommitLocked(productKey, sectionId, mode, qty, lockAfter, unlockFirst);
                    _stateVersion++;
                    TouchPhoneLocked(deviceId, deviceName, sectionId, sectionName, 1);

                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["duplicate"] = false;
                    r["seq"] = _eventsSeq;
                    r["eventId"] = eventId;
                    r["stateVersion"] = _stateVersion;
                    return ser.Serialize(r);
                }
            }

            if (method == "POST" && normPath == "/api/stocktake/create-section") {
                Dictionary<string, object> d = ser.DeserializeObject(string.IsNullOrWhiteSpace(body) ? "{}" : body) as Dictionary<string, object>;
                if (d == null) { statusCode = 400; return "{\"ok\":false,\"error\":\"Invalid JSON\"}"; }
                string token = StrVal(d, "token", "");
                string deviceId = StrVal(d, "deviceId", "");
                string deviceName = StrVal(d, "deviceName", "Android Scanner");
                string name = StrVal(d, "name", "").Trim();
                if (string.IsNullOrEmpty(name)) { statusCode = 400; return "{\"ok\":false,\"error\":\"Missing section name\"}"; }

                lock (_sync) {
                    if (!string.IsNullOrEmpty(_roomCode) && token != _roomCode) {
                        statusCode = 401;
                        return "{\"ok\":false,\"error\":\"Invalid pairing code\"}";
                    }
                    Dictionary<string, object> existingSec = null;
                    for (int i = 0; i < _sections.Count; i++) {
                        Dictionary<string, object> s = _sections[i] as Dictionary<string, object>;
                        if (s != null && string.Equals(StrVal(s, "name", ""), name, StringComparison.OrdinalIgnoreCase)) {
                            existingSec = s;
                            break;
                        }
                    }
                    if (existingSec == null) {
                        string secId = "sec_" + NowMs() + "_" + (_sections.Count + 1);
                        existingSec = new Dictionary<string, object>();
                        existingSec["id"] = secId;
                        existingSec["name"] = name;
                        existingSec["createdAt"] = NowMs();
                        existingSec["order"] = _sections.Count + 1;
                        _sections.Add(existingSec);
                        _eventsSeq++;
                        Dictionary<string, object> ev = new Dictionary<string, object>();
                        ev["seq"] = _eventsSeq;
                        ev["type"] = "CREATE_SECTION";
                        ev["eventId"] = "sec_ev_" + _eventsSeq;
                        ev["createdAt"] = NowMs();
                        ev["deviceId"] = deviceId;
                        ev["deviceName"] = deviceName;
                        ev["sectionId"] = secId;
                        ev["name"] = name;
                        _events.Add(ev);
                        _stateVersion++;
                    }
                    TouchPhoneLocked(deviceId, deviceName, StrVal(existingSec, "id", ""), name, 0);
                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["section"] = existingSec;
                    r["stateVersion"] = _stateVersion;
                    return ser.Serialize(r);
                }
            }

            if (method == "POST" && normPath == "/api/stocktake/lookup-request") {
                Dictionary<string, object> d = ser.DeserializeObject(string.IsNullOrWhiteSpace(body) ? "{}" : body) as Dictionary<string, object>;
                if (d == null) { statusCode = 400; return "{\"ok\":false,\"error\":\"Invalid JSON\"}"; }
                string token = StrVal(d, "token", "");
                lock (_sync) {
                    if (!string.IsNullOrEmpty(_roomCode) && token != _roomCode) {
                        statusCode = 401;
                        return "{\"ok\":false,\"error\":\"Invalid pairing code\"}";
                    }
                    string reqId = StrVal(d, "requestId", "lk_" + Guid.NewGuid().ToString("N"));
                    Dictionary<string, object> reqObj = new Dictionary<string, object>();
                    reqObj["requestId"] = reqId;
                    reqObj["rawCode"] = StrVal(d, "rawCode", "");
                    reqObj["parsedCode"] = StrVal(d, "parsedCode", "");
                    reqObj["sectionId"] = StrVal(d, "sectionId", "");
                    reqObj["createdAt"] = NowMs();
                    _lookupRequests[reqId] = reqObj;

                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["requestId"] = reqId;
                    return ser.Serialize(r);
                }
            }

            if (method == "GET" && normPath == "/api/stocktake/lookup-result") {
                string reqId = qs.ContainsKey("requestId") ? qs["requestId"] : "";
                lock (_sync) {
                    Dictionary<string, object> resObj;
                    if (_lookupResults.TryGetValue(reqId, out resObj)) {
                        Dictionary<string, object> r = new Dictionary<string, object>();
                        r["ok"] = true;
                        r["ready"] = true;
                        r["result"] = resObj;
                        return ser.Serialize(r);
                    }
                    return "{\"ok\":true,\"ready\":false}";
                }
            }

            if (method == "POST" && normPath == "/api/stocktake/lookup-respond") {
                Dictionary<string, object> d = ser.DeserializeObject(string.IsNullOrWhiteSpace(body) ? "{}" : body) as Dictionary<string, object>;
                if (d == null) { statusCode = 400; return "{\"ok\":false,\"error\":\"Invalid JSON\"}"; }
                string reqId = StrVal(d, "requestId", "");
                Dictionary<string, object> resObj = d.ContainsKey("result") && d["result"] is Dictionary<string, object>
                    ? (Dictionary<string, object>)d["result"]
                    : d;
                lock (_sync) {
                    if (_blindCount && resObj.ContainsKey("systemStock")) {
                        resObj.Remove("systemStock");
                    }
                    _lookupResults[reqId] = resObj;
                    _lookupRequests.Remove(reqId);
                    return "{\"ok\":true}";
                }
            }

            if (method == "GET" && normPath == "/api/stocktake/events") {
                long sinceSeq = 0;
                if (qs.ContainsKey("sinceSeq")) long.TryParse(qs["sinceSeq"], out sinceSeq);
                long now = NowMs();
                lock (_sync) {
                    ArrayList outEvents = new ArrayList();
                    for (int i = 0; i < _events.Count; i++) {
                        Dictionary<string, object> ev = _events[i] as Dictionary<string, object>;
                        if (ev != null && LongVal(ev, "seq", 0) > sinceSeq) outEvents.Add(ev);
                    }

                    ArrayList outLookups = new ArrayList();
                    List<string> staleLookups = new List<string>();
                    foreach (KeyValuePair<string, Dictionary<string, object>> kv in _lookupRequests) {
                        long createdAt = LongVal(kv.Value, "createdAt", 0);
                        if (now - createdAt > 30000) {
                            staleLookups.Add(kv.Key);
                        } else if (!_lookupResults.ContainsKey(kv.Key)) {
                            outLookups.Add(kv.Value);
                        }
                    }
                    for (int i = 0; i < staleLookups.Count; i++) _lookupRequests.Remove(staleLookups[i]);

                    ArrayList outPhones = new ArrayList();
                    foreach (KeyValuePair<string, Dictionary<string, object>> kv in _phones) {
                        Dictionary<string, object> ph = new Dictionary<string, object>(kv.Value);
                        bool revoked = BoolVal(ph, "revoked", false);
                        long lastSeen = LongVal(ph, "lastSeenAt", 0);
                        ph["online"] = !revoked && (now - lastSeen < 15000);
                        outPhones.Add(ph);
                    }

                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["ok"] = true;
                    r["lastSeq"] = _eventsSeq;
                    r["events"] = outEvents;
                    r["pendingLookups"] = outLookups;
                    r["phones"] = outPhones;
                    r["lanPort"] = _port;
                    r["lanIps"] = _lanIps;
                    return ser.Serialize(r);
                }
            }

            if (method == "POST" && normPath == "/api/stocktake/disconnect-phone") {
                Dictionary<string, object> d = ser.DeserializeObject(string.IsNullOrWhiteSpace(body) ? "{}" : body) as Dictionary<string, object>;
                string deviceId = d != null ? StrVal(d, "deviceId", "") : "";
                lock (_sync) {
                    Dictionary<string, object> ph;
                    if (!string.IsNullOrEmpty(deviceId) && _phones.TryGetValue(deviceId, out ph)) {
                        ph["revoked"] = true;
                    }
                    return "{\"ok\":true}";
                }
            }

            statusCode = 404;
            return "{\"ok\":false,\"error\":\"Unknown stocktake endpoint\"}";
        } catch (Exception ex) {
            statusCode = 500;
            Dictionary<string, object> err = new Dictionary<string, object>();
            err["ok"] = false;
            err["error"] = ex.Message;
            return ser.Serialize(err);
        }
    }
}
'@
try { Add-Type -TypeDefinition $lanHubCode -ReferencedAssemblies @("System.Web.Extensions") -ErrorAction Stop } catch {}

function Print-Images([string[]]$images, [string]$printerName, [double]$widthMm, [double]$heightMm) {
    $bitmaps = New-Object System.Collections.ArrayList
    foreach ($b64 in $images) {
        if (-not $b64) { continue }
        $i = $b64.IndexOf(",")
        if ($i -ge 0) { $b64 = $b64.Substring($i + 1) }
        $bytes = [Convert]::FromBase64String($b64)
        $ms = New-Object System.IO.MemoryStream(,$bytes)
        try {
            $srcImg = [System.Drawing.Image]::FromStream($ms)
            try {
                $bmpCopy = New-Object System.Drawing.Bitmap($srcImg.Width, $srcImg.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
                $gCopy = [System.Drawing.Graphics]::FromImage($bmpCopy)
                $gCopy.Clear([System.Drawing.Color]::White)
                $gCopy.DrawImage($srcImg, 0, 0, $srcImg.Width, $srcImg.Height)
                $gCopy.Dispose()
                [void]$bitmaps.Add($bmpCopy)
            } finally { $srcImg.Dispose() }
        } finally { $ms.Dispose() }
    }
    if ($bitmaps.Count -eq 0) { throw "No image data received" }

    $wH = [int][Math]::Round(($widthMm / 25.4) * 100)
    $hH = [int][Math]::Round(($heightMm / 25.4) * 100)

    $pd = New-Object System.Drawing.Printing.PrintDocument
    $pd.DocumentName = "AHL Medicine Label"
    if ($printerName) { $pd.PrinterSettings.PrinterName = $printerName }
    if (-not $pd.PrinterSettings.IsValid) { throw "Printer not found: $printerName" }
    $pd.DefaultPageSettings.PaperSize = New-Object System.Drawing.Printing.PaperSize("AHL_Label", $wH, $hH)
    $pd.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
    $pd.OriginAtMargins = $false
    $pd.PrintController = New-Object System.Drawing.Printing.StandardPrintController

    $printState = @{ index = 0; list = $bitmaps; w = $wH; h = $hH }
    $handler = {
        param($sender, $e)
        $img = $printState.list[$printState.index]
        $g = $e.Graphics
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::None
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
        $destW = if ($e.PageBounds.Width -gt 0) { [single]$e.PageBounds.Width } else { [single]$printState.w }
        $destH = if ($e.PageBounds.Height -gt 0) { [single]$e.PageBounds.Height } else { [single]$printState.h }
        $rects = [AhlRawPrinter]::ImageToBlackRects($img, $destW, $destH)
        if ($rects -and $rects.Length -gt 0) {
            $g.FillRectangles([System.Drawing.Brushes]::Black, $rects)
        }
        $printState.index++
        $e.HasMorePages = ($printState.index -lt $printState.list.Count)
    }.GetNewClosure()
    $pd.add_PrintPage($handler)
    try { $pd.Print() } finally {
        $pd.Dispose()
        foreach ($b in $bitmaps) { $b.Dispose() }
    }
    return $bitmaps.Count
}

function Set-CorsHeaders($req, $res) {
    $origin = $req.Headers["Origin"]
    if ([string]::IsNullOrEmpty($origin) -or $origin -eq "null") {
        $res.Headers["Access-Control-Allow-Origin"] = "*"
    } else {
        $res.Headers["Access-Control-Allow-Origin"] = $origin
        $res.Headers["Vary"] = "Origin"
    }
    $res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    $reqHeaders = $req.Headers["Access-Control-Request-Headers"]
    $res.Headers["Access-Control-Allow-Headers"] = $(if ($reqHeaders) { $reqHeaders } else { "Content-Type, Access-Control-Request-Private-Network, Authorization, X-Requested-With, Accept, Cache-Control, Pragma" })
    $res.Headers["Access-Control-Allow-Private-Network"] = "true"
    $res.Headers["Access-Control-Max-Age"] = "86400"
    $res.Headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
}

function Send-RawJson($res, [string]$jsonText, [int]$code = 200) {
    $buf = $utf8NoBom.GetBytes($jsonText)
    $res.StatusCode = $code
    $res.ContentType = "application/json; charset=utf-8"
    $res.ContentLength64 = $buf.Length
    $res.OutputStream.Write($buf, 0, $buf.Length)
    $res.Close()
}

function Send-ObjJson($res, $obj, [int]$code = 200) {
    $json = $obj | ConvertTo-Json -Depth 6 -Compress
    Send-RawJson $res $json $code
}

function Read-BodyText($req) {
    $reader = New-Object System.IO.StreamReader($req.InputStream, $utf8NoBom)
    $body = $reader.ReadToEnd()
    $reader.Close()
    if ($null -eq $body) { return "" }
    return $body.Trim()
}

function Read-JsonEnvelope([string[]]$candidates) {
    foreach ($Candidate in $candidates) {
        if (-not $Candidate -or -not (Test-Path $Candidate)) { continue }
        try {
            $Raw = [System.IO.File]::ReadAllText($Candidate, $utf8NoBom).Trim()
            if ([string]::IsNullOrWhiteSpace($Raw)) { continue }
            $null = $Raw | ConvertFrom-Json
            $UpdMatch = [regex]::Match($Raw, '"updatedAt"\s*:\s*(\d+)')
            if ($UpdMatch.Success) { $Upd = [int64]$UpdMatch.Groups[1].Value }
            else { $Upd = [int64]([DateTimeOffset](Get-Item $Candidate).LastWriteTimeUtc).ToUnixTimeMilliseconds() }
            return @{ exists = $true; updatedAt = $Upd; rawJson = $Raw }
        } catch {}
    }
    return @{ exists = $false; updatedAt = 0; rawJson = "null" }
}

function Normalize-EnvelopeJson([string]$trimmed, [int64]$nowMs) {
    $parsed = $trimmed | ConvertFrom-Json
    if ($trimmed.StartsWith("{") -and $trimmed.EndsWith("}")) {
        $inner = $trimmed.Substring(1, $trimmed.Length - 2).Trim()
        $inner = [regex]::Replace($inner, '^\s*("(?:ok|exists|updatedAt)"\s*:\s*(?:true|false|null|\d+)\s*,\s*)+', '')
        $inner = [regex]::Replace($inner, '(,\s*"(?:ok|exists|updatedAt)"\s*:\s*(?:true|false|null|\d+))+\s*$', '')
        $inner = [regex]::Replace($inner, '^\s*"(?:ok|exists|updatedAt)"\s*:\s*(?:true|false|null|\d+)\s*$', '')
        $inner = $inner.Trim()
        $outJson = if ([string]::IsNullOrWhiteSpace($inner)) {
            "{`"updatedAt`":$nowMs}"
        } else {
            "{`"updatedAt`":$nowMs,$inner}"
        }
        try {
            $null = $outJson | ConvertFrom-Json
            return $outJson
        } catch {}
    }
    if ($null -eq $parsed -or ($parsed -isnot [System.Management.Automation.PSCustomObject])) {
        throw "Invalid JSON object payload"
    }
    $obj = [ordered]@{ updatedAt = $nowMs }
    foreach ($prop in $parsed.PSObject.Properties) {
        if ($prop.Name -in @("ok", "exists", "updatedAt")) { continue }
        $obj[$prop.Name] = $prop.Value
    }
    return ($obj | ConvertTo-Json -Depth 20 -Compress)
}

function Read-DbEnvelope {
    return (Read-JsonEnvelope @($DbFile, $DbBackupFile))
}

function Read-RawJsonFile([string]$filePath) {
    if (Test-Path $filePath) {
        try {
            $Raw = [System.IO.File]::ReadAllText($filePath, $utf8NoBom).Trim()
            if (-not [string]::IsNullOrWhiteSpace($Raw)) {
                $null = $Raw | ConvertFrom-Json
                return $Raw
            }
        } catch {}
    }
    return $null
}

function Start-DualListener([int]$listenPort) {
    $sets = @(
        @("http://localhost:$listenPort/", "http://127.0.0.1:$listenPort/"),
        @("http://localhost:$listenPort/")
    )
    foreach ($s in $sets) {
        $l = New-Object System.Net.HttpListener
        foreach ($p in $s) { [void]$l.Prefixes.Add($p) }
        try {
            $l.Start()
            return $l
        } catch {
            try { $l.Close() } catch {}
        }
    }
    return $null
}

$listenerSync = Start-DualListener -listenPort $syncPort
$listenerPrint = Start-DualListener -listenPort $printPort
if (-not $listenerSync -and -not $listenerPrint) {
    exit
}

$script:lanIps = Get-LocalLanIPv4Addresses
$StocktakeHubFile = Join-Path $DataDir "stocktake_lan_hub.json"
try { [PharPlusLanHub]::Start($lanStocktakePort, $script:lanIps, $StocktakeHubFile, $serverVersion) } catch {}

# Create System Tray Icon (NotifyIcon) - Dedicated Unified Server Hub (no plus sign)
function New-ServerTrayPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    if ($d -gt $w) { $d = $w }
    if ($d -gt $h) { $d = $h }
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

$bmpIcon = New-Object System.Drawing.Bitmap(32, 32, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$gIcon = [System.Drawing.Graphics]::FromImage($bmpIcon)
$gIcon.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$gIcon.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$gIcon.Clear([System.Drawing.Color]::Transparent)

$srvBgPath = New-ServerTrayPath 1 1 30 30 7
$srvBgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    [System.Drawing.PointF]::new(0, 0),
    [System.Drawing.PointF]::new(32, 32),
    [System.Drawing.Color]::FromArgb(15, 23, 42),
    [System.Drawing.Color]::FromArgb(29, 78, 216)
)
$gIcon.FillPath($srvBgBrush, $srvBgPath)
$srvRimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(56, 189, 248), 1.6)
$gIcon.DrawPath($srvRimPen, $srvBgPath)

# Left dual-port link bar (cyan)
$linkBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(56, 189, 248))
$linkPath = New-ServerTrayPath 4.5 9.5 2.4 13 1.2
$gIcon.FillPath($linkBrush, $linkPath)

# Top blade (Sync 8080) + Emerald LED
$bladeBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(241, 245, 249))
$topBladePath = New-ServerTrayPath 8.5 7 18.5 7.5 2.2
$gIcon.FillPath($bladeBrush, $topBladePath)
$ledGreen = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(16, 185, 129))
$gIcon.FillEllipse($ledGreen, 10.5, 9.2, 3.2, 3.2)
$slotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(140, 30, 58, 138))
$gIcon.FillRectangle($slotBrush, 15.5, 10.0, 9.0, 1.8)

# Bottom blade (Print 9123) + Amber LED
$botBladePath = New-ServerTrayPath 8.5 17.5 18.5 7.5 2.2
$gIcon.FillPath($bladeBrush, $botBladePath)
$ledAmber = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(245, 158, 11))
$gIcon.FillEllipse($ledAmber, 10.5, 19.7, 3.2, 3.2)
$gIcon.FillRectangle($slotBrush, 15.5, 20.5, 9.0, 1.8)

$gIcon.Dispose()

$trayIcon = New-Object System.Windows.Forms.NotifyIcon
$trayIcon.Icon = [System.Drawing.Icon]::FromHandle($bmpIcon.GetHicon())
$trayIcon.Text = "Pharmacy Unified Server v$serverVersion ($syncPort & $printPort)"
$trayIcon.Visible = $true

$contextMenu = New-Object System.Windows.Forms.ContextMenuStrip
$statusItem = New-Object System.Windows.Forms.ToolStripMenuItem("Pharmacy Unified Server v$serverVersion`: Online ($syncPort & $printPort)")
$statusItem.Enabled = $false
[void]$contextMenu.Items.Add($statusItem)
[void]$contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$printersMenu = New-Object System.Windows.Forms.ToolStripMenuItem("Active Thermal Printer")
function Update-TrayPrintersMenu {
    $printersMenu.DropDownItems.Clear()
    foreach ($pName in (Get-InstalledPrinters)) {
        $item = New-Object System.Windows.Forms.ToolStripMenuItem($pName)
        $item.Checked = ($pName -eq $script:selectedPrinter)
        $item.Tag = $pName
        $item.add_Click({
            param($s, $e)
            $script:selectedPrinter = [string]$s.Tag
            Save-ConfigPrinter $script:selectedPrinter
            Update-TrayPrintersMenu
        })
        [void]$printersMenu.DropDownItems.Add($item)
    }
}
Update-TrayPrintersMenu
[void]$contextMenu.Items.Add($printersMenu)
[void]$contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$openDepositItem = New-Object System.Windows.Forms.ToolStripMenuItem("Open Deposit Financial Site")
$openDepositItem.add_Click({ Start-Process "https://deposit-rust-three.vercel.app/" })
[void]$contextMenu.Items.Add($openDepositItem)

$openLabelItem = New-Object System.Windows.Forms.ToolStripMenuItem("Open Label Printer Site")
$openLabelItem.add_Click({ Start-Process "https://label.ahesolu.com" })
[void]$contextMenu.Items.Add($openLabelItem)

$openDataSoluItem = New-Object System.Windows.Forms.ToolStripMenuItem("Open PharPlus Pharmacy Site")
$openDataSoluItem.add_Click({ Start-Process "https://data.ahesolu.com" })
[void]$contextMenu.Items.Add($openDataSoluItem)

$openJulebItem = New-Object System.Windows.Forms.ToolStripMenuItem("Open Juleb POS")
$openJulebItem.add_Click({ Start-Process "https://farabi.juleb.com" })
[void]$contextMenu.Items.Add($openJulebItem)

$openDataItem = New-Object System.Windows.Forms.ToolStripMenuItem("Open Data Folder")
$openDataItem.add_Click({ Start-Process "explorer.exe" $DataDir })
[void]$contextMenu.Items.Add($openDataItem)

[void]$contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

function Compare-SemverStr([string]$a, [string]$b) {
    $pa = ($a -replace '[^0-9.]', '').Split('.')
    $pb = ($b -replace '[^0-9.]', '').Split('.')
    for ($i = 0; $i -lt 3; $i++) {
        $va = if ($i -lt $pa.Length -and $pa[$i]) { [int]$pa[$i] } else { 0 }
        $vb = if ($i -lt $pb.Length -and $pb[$i]) { [int]$pb[$i] } else { 0 }
        if ($va -gt $vb) { return 1 }
        if ($va -lt $vb) { return -1 }
    }
    return 0
}

function Invoke-TrayUpdateCheck([bool]$interactive = $true) {
    $bestMeta = $null
    $bestVer = $serverVersion
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    foreach ($u in $versionManifestUrls) {
        try {
            $meta = Invoke-RestMethod -Uri "$u`?t=$ts" -TimeoutSec 3 -ErrorAction Stop
            if ($meta -and $meta.latestVersion -and ((Compare-SemverStr $meta.latestVersion $bestVer) -gt 0)) {
                $bestVer = [string]$meta.latestVersion
                $bestMeta = $meta
            }
        } catch {}
    }
    if ($bestMeta) {
        $dl = if ($bestMeta.downloadUrl) { [string]$bestMeta.downloadUrl } else { "https://deposit-rust-three.vercel.app/downloads/Pharmacy_Local_Server.bat" }
        try { $trayIcon.ShowBalloonTip(5000, "Server Update Available (v$($bestMeta.latestVersion))", "Current: v$serverVersion. Opening download link...", [System.Windows.Forms.ToolTipIcon]::Info) } catch {}
        if ($interactive) { Start-Process $dl }
    } elseif ($interactive) {
        try { $trayIcon.ShowBalloonTip(3000, "Pharmacy Unified Server", "You are running the latest version (v$serverVersion).", [System.Windows.Forms.ToolTipIcon]::Info) } catch {}
    }
}

$checkUpdateItem = New-Object System.Windows.Forms.ToolStripMenuItem("Check for Server Update")
$checkUpdateItem.add_Click({ Invoke-TrayUpdateCheck -interactive $true })
[void]$contextMenu.Items.Add($checkUpdateItem)

$allowLanFwItem = New-Object System.Windows.Forms.ToolStripMenuItem("Allow LAN Phones in Firewall (Port $lanStocktakePort)")
$allowLanFwItem.add_Click({
    try {
        Start-Process "netsh" -Verb RunAs -ArgumentList "advfirewall firewall add rule name=`"PharPlus LAN Scanner $lanStocktakePort`" dir=in action=allow protocol=TCP localport=$lanStocktakePort profile=private,domain" -Wait
        try { $trayIcon.ShowBalloonTip(4000, "PharPlus LAN Scanner", "Windows Firewall rule added for port $lanStocktakePort.", [System.Windows.Forms.ToolTipIcon]::Info) } catch {}
    } catch {}
})
[void]$contextMenu.Items.Add($allowLanFwItem)

$autoStartItem = New-Object System.Windows.Forms.ToolStripMenuItem("Auto-Start with Windows")
$autoStartItem.Checked = (Test-AutoStartEnabled)
$autoStartItem.add_Click({
    if (Test-AutoStartEnabled) {
        Disable-UnifiedAutoStart
        $autoStartItem.Checked = $false
    } else {
        Enable-UnifiedAutoStart -vbsPath $launcherVbs
        $autoStartItem.Checked = $true
    }
})
[void]$contextMenu.Items.Add($autoStartItem)

$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem("Exit Unified Server")
$exitItem.add_Click({
    $script:keepRunning = $false
    try { [PharPlusLanHub]::Stop() } catch {}
    try { if ($listenerSync) { $listenerSync.Stop() } } catch {}
    try { if ($listenerPrint) { $listenerPrint.Stop() } } catch {}
    $trayIcon.Visible = $false
})
[void]$contextMenu.Items.Add($exitItem)
$trayIcon.ContextMenuStrip = $contextMenu

try {
    $trayIcon.ShowBalloonTip(3000, "Pharmacy Unified Server", "Active on ports $syncPort & $printPort`nPrinter: $script:selectedPrinter", [System.Windows.Forms.ToolTipIcon]::Info)
} catch {}

function Handle-PrintEndpoints($req, $res, [string]$path, [string]$method) {
    if ($method -eq "GET" -and $path -eq "/api/ping") {
        Send-ObjJson $res @{
            ok = $true
            serverId = $serverId
            version = $serverVersion
            unified = $true
            port = $syncPort
            syncPort = $syncPort
            printPort = $printPort
            posBridge = $true
            labelBridge = $true
            analyticsBridge = $true
            printer = $script:selectedPrinter
            dataDir = $DataDir
        }
        return $true
    }
    if ($method -eq "GET" -and ($path -eq "/status" -or $path -eq "/" -or $path -eq "/api/label/status")) {
        $printersList = Get-InstalledPrinters
        Send-ObjJson $res @{
            status = "online"
            serverId = $serverId
            version = $serverVersion
            unified = $true
            message = "Pharmacy Unified Print & Sync Server (v$serverVersion)"
            config = @{
                serverId = $serverId
                version = $serverVersion
                unified = $true
                method = "VECTOR_BLACK_RECTS"
                background = $true
                autostart = (Test-AutoStartEnabled)
                syncPort = $syncPort
                printPort = $printPort
                printer = $script:selectedPrinter
                target = $script:selectedPrinter
                printers = $printersList
                dataDir = $DataDir
            }
        }
        return $true
    }
    if ($method -eq "GET" -and $path -eq "/api/label/recipes") {
        $envData = Read-JsonEnvelope @($LabelRecipesFile, $LabelRecipesBackupFile)
        $existsBool = if ($envData.exists) { "true" } else { "false" }
        if ($req.QueryString["meta"] -eq "1") {
            Send-RawJson $res "{`"ok`":true,`"exists`":$existsBool,`"updatedAt`":$($envData.updatedAt)}" 200
            return $true
        }
        if ($envData.exists -and $envData.rawJson.StartsWith("{")) {
            Send-RawJson $res ("{`"ok`":true,`"exists`":true," + $envData.rawJson.Substring(1)) 200
        } else {
            Send-RawJson $res "{`"ok`":true,`"exists`":false,`"updatedAt`":0,`"pinnedRecipes`":[],`"customMedicines`":[],`"defaultMedicineEdits`":{},`"printHistory`":[],`"pharmacists`":[],`"settings`":{}}" 200
        }
        return $true
    }
    if ($method -eq "POST" -and $path -eq "/api/label/recipes") {
        $trimmed = Read-BodyText $req
        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            Send-RawJson $res "{`"ok`":false,`"error`":`"Empty body`"}" 400
            return $true
        }
        $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $outJson = Normalize-EnvelopeJson $trimmed $nowMs
        if (Test-Path $LabelRecipesFile) { Copy-Item -Path $LabelRecipesFile -Destination $LabelRecipesBackupFile -Force -ErrorAction SilentlyContinue }
        [System.IO.File]::WriteAllText($LabelRecipesTmpFile, $outJson, $utf8NoBom)
        Move-Item -Path $LabelRecipesTmpFile -Destination $LabelRecipesFile -Force
        Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
        return $true
    }
    if ($method -eq "GET" -and $path -eq "/api/label/catalog") {
        $envData = Read-JsonEnvelope @($LabelCatalogFile)
        $existsBool = if ($envData.exists) { "true" } else { "false" }
        if ($req.QueryString["meta"] -eq "1") {
            Send-RawJson $res "{`"ok`":true,`"exists`":$existsBool,`"updatedAt`":$($envData.updatedAt)}" 200
            return $true
        }
        if ($envData.exists -and $envData.rawJson.StartsWith("{")) {
            Send-RawJson $res ("{`"ok`":true,`"exists`":true," + $envData.rawJson.Substring(1)) 200
        } else {
            Send-RawJson $res "{`"ok`":true,`"exists`":false,`"updatedAt`":0,`"items`":[]}" 200
        }
        return $true
    }
    if ($method -eq "POST" -and $path -eq "/api/label/catalog") {
        $trimmed = Read-BodyText $req
        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            Send-RawJson $res "{`"ok`":false,`"error`":`"Empty body`"}" 400
            return $true
        }
        $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $outJson = Normalize-EnvelopeJson $trimmed $nowMs
        [System.IO.File]::WriteAllText($LabelCatalogTmpFile, $outJson, $utf8NoBom)
        Move-Item -Path $LabelCatalogTmpFile -Destination $LabelCatalogFile -Force
        Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
        return $true
    }
    if ($method -eq "GET" -and ($path -eq "/printers" -or $path -eq "/api/label/printers")) {
        $printersList = Get-InstalledPrinters
        Send-ObjJson $res @{ success = $true; selected = $script:selectedPrinter; printers = $printersList }
        return $true
    }
    if ($method -eq "POST" -and ($path -eq "/set_printer" -or $path -eq "/api/label/set_printer")) {
        $body = Read-BodyText $req
        $d = if ($body) { $body | ConvertFrom-Json } else { $null }
        if ($d -and $d.printer) {
            $script:selectedPrinter = [string]$d.printer
            Save-ConfigPrinter $script:selectedPrinter
            Update-TrayPrintersMenu
        }
        Send-ObjJson $res @{ success = $true; printer = $script:selectedPrinter }
        return $true
    }
    if ($method -eq "POST" -and ($path -eq "/print_image" -or $path -eq "/api/label/print_image")) {
        $body = Read-BodyText $req
        $d = if ($body) { $body | ConvertFrom-Json } else { $null }
        $printer = if ($d -and $d.printer) { [string]$d.printer } else { $script:selectedPrinter }
        $w = if ($d -and $d.width_mm) { [double]$d.width_mm } else { 101.6 }
        $h = if ($d -and $d.height_mm) { [double]$d.height_mm } else { 50.8 }
        $imgs = @()
        if ($d -and $d.images) { $imgs = @($d.images) } elseif ($d -and $d.image) { $imgs = @($d.image) }
        try {
            $n = Print-Images -images $imgs -printerName $printer -widthMm $w -heightMm $h
            Send-ObjJson $res @{ success = $true; printer = $printer; message = "Printed $n label(s)" }
        } catch {
            Send-ObjJson $res @{ success = $false; message = $_.Exception.Message } 500
        }
        return $true
    }
    if ($method -eq "POST" -and ($path -eq "/print" -or $path -eq "/api/label/print")) {
        $body = Read-BodyText $req
        $d = if ($body) { $body | ConvertFrom-Json } else { $null }
        $printer = if ($d -and $d.printer) { [string]$d.printer } else { $script:selectedPrinter }
        $ok = $false
        try { $ok = [AhlRawPrinter]::Send($printer, [System.Text.Encoding]::UTF8.GetBytes([string]$d.raw_code)) } catch {}
        Send-ObjJson $res @{ success = $ok; message = $(if ($ok) { "Raw code sent to $printer" } else { "Raw print failed on $printer" }) }
        return $true
    }
    if ($method -eq "GET" -and $path -eq "/get_db") {
        $raw = Read-RawJsonFile $LabelRecipesFile
        if ($null -ne $raw) { Send-RawJson $res $raw 200 } else { Send-RawJson $res "{}" 200 }
        return $true
    }
    if ($method -eq "POST" -and $path -eq "/save_db") {
        $trimmed = Read-BodyText $req
        if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
            $null = $trimmed | ConvertFrom-Json
            [System.IO.File]::WriteAllText($LabelRecipesTmpFile, $trimmed, $utf8NoBom)
            Move-Item -Path $LabelRecipesTmpFile -Destination $LabelRecipesFile -Force
        }
        Send-ObjJson $res @{ success = $true }
        return $true
    }
    if ($method -eq "POST" -and $path -eq "/shutdown") {
        Send-ObjJson $res @{ success = $true }
        $script:keepRunning = $false
        try { if ($listenerSync) { $listenerSync.Stop() } } catch {}
        try { if ($listenerPrint) { $listenerPrint.Stop() } } catch {}
        return $true
    }
    return $false
}

function Handle-SyncHttp($ctx) {
    $req = $ctx.Request
    $res = $ctx.Response
    try {
        Set-CorsHeaders $req $res
        $method = $req.HttpMethod
        if ($method -eq "OPTIONS") {
            $res.StatusCode = 204
            $res.ContentLength64 = 0
            $res.Close()
            return
        }

        $path = ([System.Uri]::UnescapeDataString($req.Url.AbsolutePath)).ToLowerInvariant()

        if ($path -eq "/api/ping" -and $method -eq "GET") {
            $script:lanIps = Get-LocalLanIPv4Addresses
            try { [PharPlusLanHub]::UpdateLanIps($script:lanIps) } catch {}
            Send-ObjJson $res @{
                ok = $true
                serverId = $serverId
                version = $serverVersion
                unified = $true
                port = $syncPort
                syncPort = $syncPort
                printPort = $printPort
                lanPort = $lanStocktakePort
                lanIps = @($script:lanIps)
                posBridge = $true
                labelBridge = $true
                analyticsBridge = $true
                stocktakeLanBridge = $true
                printer = $script:selectedPrinter
                dataDir = $DataDir
            }
            return
        }

        if ($path.StartsWith("/api/stocktake/")) {
            $bodyStr = if ($method -eq "POST") { Read-BodyText $req } else { "" }
            $qStr = if ($req.Url -and $req.Url.Query) { $req.Url.Query } else { "" }
            $hubCode = 200
            $hubJson = [PharPlusLanHub]::HandleApi($method, $path, $qStr, $bodyStr, [ref]$hubCode)
            Send-RawJson $res $hubJson $hubCode
            return
        }

        if ($path -eq "/api/shutdown" -and $method -eq "POST") {
            Send-ObjJson $res @{ ok = $true }
            $script:keepRunning = $false
            try { [PharPlusLanHub]::Stop() } catch {}
            try { if ($listenerSync) { $listenerSync.Stop() } } catch {}
            try { if ($listenerPrint) { $listenerPrint.Stop() } } catch {}
            return
        }

        if ($path -eq "/api/pos/session" -and $method -eq "GET") {
            $posRaw = Read-RawJsonFile $PosSessionFile
            if ($null -ne $posRaw -and $posRaw.StartsWith("{")) {
                Send-RawJson $res ("{`"ok`":true," + $posRaw.Substring(1)) 200
            } else {
                Send-RawJson $res "{`"ok`":true,`"updatedAt`":0,`"activeSession`":null,`"lastClosed`":null}" 200
            }
            return
        }

        if ($path -eq "/api/pos/session-open" -and $method -eq "POST") {
            $trimmed = Read-BodyText $req
            if ([string]::IsNullOrWhiteSpace($trimmed)) {
                Send-RawJson $res "{`"ok`":false,`"error`":`"Empty body`"}" 400
                return
            }
            $null = $trimmed | ConvertFrom-Json
            $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $outJson = "{`"updatedAt`":$nowMs,`"activeSession`":$trimmed,`"lastClosed`":null}"
            [System.IO.File]::WriteAllText($PosSessionTmpFile, $outJson, $utf8NoBom)
            Move-Item -Path $PosSessionTmpFile -Destination $PosSessionFile -Force
            Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
            return
        }

        if ($path -eq "/api/pos/session-close" -and $method -eq "POST") {
            $trimmed = Read-BodyText $req
            $lastClosedRaw = "null"
            if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
                $null = $trimmed | ConvertFrom-Json
                $lastClosedRaw = $trimmed
            }
            $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $outJson = "{`"updatedAt`":$nowMs,`"activeSession`":null,`"lastClosed`":$lastClosedRaw}"
            [System.IO.File]::WriteAllText($PosSessionTmpFile, $outJson, $utf8NoBom)
            Move-Item -Path $PosSessionTmpFile -Destination $PosSessionFile -Force
            Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
            return
        }

        if ($path.StartsWith("/api/label/")) {
            $handled = Handle-PrintEndpoints $req $res $path $method
            if ($handled) { return }
        }

        if ($path -eq "/api/analytics/snapshot" -and $method -eq "GET") {
            if ($req.QueryString["meta"] -eq "1") {
                $metaRaw = Read-RawJsonFile $AnalyticsMetaFile
                if ($null -ne $metaRaw -and $metaRaw.StartsWith("{")) {
                    Send-RawJson $res ("{`"ok`":true,`"exists`":true," + $metaRaw.Substring(1)) 200
                    return
                }
                if (Test-Path $AnalyticsSnapshotFile) {
                    $updMs = [int64]([DateTimeOffset](Get-Item $AnalyticsSnapshotFile).LastWriteTimeUtc).ToUnixTimeMilliseconds()
                    Send-RawJson $res "{`"ok`":true,`"exists`":true,`"updatedAt`":$updMs}" 200
                    return
                }
                Send-RawJson $res "{`"ok`":true,`"exists`":false,`"updatedAt`":0}" 200
                return
            }

            $snapRaw = $null
            foreach ($cand in @($AnalyticsSnapshotFile, $AnalyticsSnapshotBackupFile)) {
                if (Test-Path $cand) {
                    try {
                        $txt = [System.IO.File]::ReadAllText($cand, $utf8NoBom).Trim()
                        if ($txt.StartsWith("{") -and $txt.EndsWith("}")) {
                            $snapRaw = $txt
                            break
                        }
                    } catch {}
                }
            }
            if ($null -ne $snapRaw) {
                Send-RawJson $res ("{`"ok`":true,`"exists`":true," + $snapRaw.Substring(1)) 200
            } else {
                Send-RawJson $res "{`"ok`":true,`"exists`":false,`"updatedAt`":0,`"snapshot`":null}" 200
            }
            return
        }

        if ($path -eq "/api/analytics/snapshot" -and $method -eq "POST") {
            $trimmed = Read-BodyText $req
            if ([string]::IsNullOrWhiteSpace($trimmed) -or -not ($trimmed.StartsWith("{") -and $trimmed.EndsWith("}"))) {
                Send-RawJson $res "{`"ok`":false,`"error`":`"Invalid JSON object payload`"}" 400
                return
            }
            $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $headSlice = if ($trimmed.Length -gt 4096) { $trimmed.Substring(0, 4096) } else { $trimmed }
            $branchMatch = [regex]::Match($headSlice, '"branchName"\s*:\s*"([^"]*)"')
            if (-not $branchMatch.Success) { $branchMatch = [regex]::Match($headSlice, '"branch"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]*)"') }
            $branchNameVal = if ($branchMatch.Success) { $branchMatch.Groups[1].Value } else { "" }
            $periodMatch = [regex]::Match($headSlice, '"periodDays"\s*:\s*(\d+)')
            $periodDaysVal = if ($periodMatch.Success) { [int]$periodMatch.Groups[1].Value } else { 90 }
            $prodMatch = [regex]::Match($headSlice, '"productsCount"\s*:\s*(\d+)')
            $prodCountVal = if ($prodMatch.Success) { [int]$prodMatch.Groups[1].Value } else { 0 }
            $dailyMatch = [regex]::Match($headSlice, '"dailySalesCount"\s*:\s*(\d+)')
            $dailyCountVal = if ($dailyMatch.Success) { [int]$dailyMatch.Groups[1].Value } else { 0 }
            $syncIsoMatch = [regex]::Match($headSlice, '"syncedAtIso"\s*:\s*"([^"]*)"')
            $syncIsoVal = if ($syncIsoMatch.Success) { $syncIsoMatch.Groups[1].Value } else { [DateTimeOffset]::UtcNow.ToString("o") }

            $metaJson = (@{
                updatedAt = $nowMs
                branchName = $branchNameVal
                periodDays = $periodDaysVal
                productsCount = $prodCountVal
                dailySalesCount = $dailyCountVal
                syncedAtIso = $syncIsoVal
            } | ConvertTo-Json -Compress)
            [System.IO.File]::WriteAllText($AnalyticsMetaTmpFile, $metaJson, $utf8NoBom)
            Move-Item -Path $AnalyticsMetaTmpFile -Destination $AnalyticsMetaFile -Force

            if ($trimmed -match '(?s)^\{\s*"updatedAt"\s*:') {
                $outJson = $trimmed
            } else {
                $outJson = "{`"updatedAt`":$nowMs," + $trimmed.Substring(1)
            }
            if (Test-Path $AnalyticsSnapshotFile) { Copy-Item -Path $AnalyticsSnapshotFile -Destination $AnalyticsSnapshotBackupFile -Force -ErrorAction SilentlyContinue }
            [System.IO.File]::WriteAllText($AnalyticsSnapshotTmpFile, $outJson, $utf8NoBom)
            Move-Item -Path $AnalyticsSnapshotTmpFile -Destination $AnalyticsSnapshotFile -Force
            Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
            return
        }

        if ($path -eq "/api/analytics/state" -and $method -eq "GET") {
            $envData = Read-JsonEnvelope @($AnalyticsStateFile)
            $existsBool = if ($envData.exists) { "true" } else { "false" }
            if ($req.QueryString["meta"] -eq "1") {
                Send-RawJson $res "{`"ok`":true,`"exists`":$existsBool,`"updatedAt`":$($envData.updatedAt)}" 200
                return
            }
            if ($envData.exists -and $envData.rawJson.StartsWith("{")) {
                Send-RawJson $res ("{`"ok`":true,`"exists`":true," + $envData.rawJson.Substring(1)) 200
            } else {
                Send-RawJson $res "{`"ok`":true,`"exists`":false,`"updatedAt`":0,`"state`":{}}" 200
            }
            return
        }

        if ($path -eq "/api/analytics/state" -and $method -eq "POST") {
            $trimmed = Read-BodyText $req
            if ([string]::IsNullOrWhiteSpace($trimmed)) {
                Send-RawJson $res "{`"ok`":false,`"error`":`"Empty body`"}" 400
                return
            }
            $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $outJson = Normalize-EnvelopeJson $trimmed $nowMs
            [System.IO.File]::WriteAllText($AnalyticsStateTmpFile, $outJson, $utf8NoBom)
            Move-Item -Path $AnalyticsStateTmpFile -Destination $AnalyticsStateFile -Force
            Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
            return
        }

        if ($path -eq "/api/state" -and $method -eq "GET") {
            $db = Read-DbEnvelope
            $existsBool = if ($db.exists) { "true" } else { "false" }
            if ($req.QueryString["meta"] -eq "1") {
                Send-RawJson $res "{`"ok`":true,`"exists`":$existsBool,`"updatedAt`":$($db.updatedAt)}" 200
                return
            }
            if (-not $db.exists) {
                Send-RawJson $res "{`"ok`":true,`"exists`":false,`"updatedAt`":0,`"state`":null}" 200
            } else {
                $raw = $db.rawJson
                if ($raw -match '(?s)^\{\s*"updatedAt"\s*:.*?"state"\s*:') {
                    Send-RawJson $res ("{`"ok`":true,`"exists`":true," + $raw.Substring(1)) 200
                } elseif ($raw -match '(?s)^\{\s*"state"\s*:') {
                    Send-RawJson $res ("{`"ok`":true,`"exists`":true,`"updatedAt`":$($db.updatedAt)," + $raw.Substring(1)) 200
                } else {
                    Send-RawJson $res ("{`"ok`":true,`"exists`":true,`"updatedAt`":$($db.updatedAt),`"state`":$raw}") 200
                }
            }
            return
        }

        if ($path -eq "/api/state" -and $method -eq "POST") {
            $trimmed = Read-BodyText $req
            if ([string]::IsNullOrWhiteSpace($trimmed)) {
                Send-RawJson $res "{`"ok`":false,`"error`":`"Empty body`"}" 400
                return
            }
            $null = $trimmed | ConvertFrom-Json
            $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            if ($trimmed -match '(?s)^\{\s*"state"\s*:') {
                $outJson = "{`"updatedAt`":$nowMs," + $trimmed.Substring(1)
            } else {
                $outJson = "{`"updatedAt`":$nowMs,`"state`":$trimmed}"
            }
            if (Test-Path $DbFile) { Copy-Item -Path $DbFile -Destination $DbBackupFile -Force -ErrorAction SilentlyContinue }
            [System.IO.File]::WriteAllText($DbTmpFile, $outJson, $utf8NoBom)
            Move-Item -Path $DbTmpFile -Destination $DbFile -Force
            Send-RawJson $res "{`"ok`":true,`"updatedAt`":$nowMs}" 200
            return
        }

        $srvLogoSvg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64' width='64' height='64'><defs><linearGradient id='sb' x1='0%' y1='0%' x2='100%' y2='100%'><stop offset='0%' stop-color='#0f172a'/><stop offset='55%' stop-color='#1e3a8a'/><stop offset='100%' stop-color='#0284c7'/></linearGradient></defs><rect x='2' y='2' width='60' height='60' rx='15' fill='url(#sb)' stroke='#38bdf8' stroke-width='2'/><path d='M12 22 C8 26, 8 38, 12 42' fill='none' stroke='#38bdf8' stroke-width='2.8' stroke-linecap='round'/><rect x='15' y='15' width='37' height='13' rx='4.5' fill='#f1f5f9'/><circle cx='22.5' cy='21.5' r='3' fill='#10b981'/><rect x='29' y='19.8' width='17' height='3.4' rx='1.7' fill='#1e3a8a' opacity='0.45'/><rect x='15' y='36' width='37' height='13' rx='4.5' fill='#f1f5f9'/><circle cx='22.5' cy='42.5' r='3' fill='#f59e0b'/><rect x='29' y='40.8' width='17' height='3.4' rx='1.7' fill='#1e3a8a' opacity='0.45'/></svg>"
        $srvFavB64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($srvLogoSvg))
        $htmlStatus = "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'><title>Pharmacy Unified Server</title><link rel='icon' type='image/svg+xml' href='data:image/svg+xml;base64,$srvFavB64'><style>body{font-family:Segoe UI,Tahoma,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0} .box{background:#1e293b;border:2px solid #38bdf8;border-radius:16px;padding:32px;max-width:560px;text-align:center;box-shadow:0 20px 40px rgba(0,0,0,.4)} h2{color:#38bdf8;margin:12px 0 8px} code{background:#0f172a;padding:4px 8px;border-radius:6px;color:#38bdf8}</style></head><body><div class='box'><div>$srvLogoSvg</div><h2>Pharmacy Unified Server is Active</h2><p>Financial &amp; POS Sync: <code>$syncPort</code> | Label Print Service: <code>$printPort</code></p><p>Active Printer: <code>$($script:selectedPrinter)</code></p></div></body></html>"
        $htmlBytes = $utf8NoBom.GetBytes($htmlStatus)
        $res.StatusCode = 200
        $res.ContentType = "text/html; charset=utf-8"
        $res.ContentLength64 = $htmlBytes.Length
        $res.OutputStream.Write($htmlBytes, 0, $htmlBytes.Length)
        $res.Close()
    } catch {
        try { Send-ObjJson $res @{ ok = $false; error = $_.Exception.Message } 500 } catch { try { $res.Close() } catch {} }
    }
}

function Handle-PrintHttp($ctx) {
    $req = $ctx.Request
    $res = $ctx.Response
    try {
        Set-CorsHeaders $req $res
        $method = $req.HttpMethod
        if ($method -eq "OPTIONS") {
            $res.StatusCode = 204
            $res.ContentLength64 = 0
            $res.Close()
            return
        }
        $path = ([System.Uri]::UnescapeDataString($req.Url.AbsolutePath)).ToLowerInvariant()
        $handled = Handle-PrintEndpoints $req $res $path $method
        if (-not $handled) {
            Send-ObjJson $res @{ error = "Not Found" } 404
        }
    } catch {
        try { $res.Close() } catch {}
    }
}

$pendingSync = if ($listenerSync) { $listenerSync.GetContextAsync() } else { $null }
$pendingPrint = if ($listenerPrint) { $listenerPrint.GetContextAsync() } else { $null }
$startupCheckDueAt = [DateTime]::UtcNow.AddSeconds(8)
$startupCheckClient = $null
$startupCheckTask = $null
$startupCheckIdx = 0
$startupCheckBestVer = $serverVersion
$startupCheckBestMeta = $null
$startupCheckDone = ($env:PFS_SKIP_UPDATE_CHECK -eq "1")

while ($script:keepRunning) {
    [System.Windows.Forms.Application]::DoEvents()
    $didWork = $false

    if (-not $startupCheckDone) {
        if ($null -eq $startupCheckTask -and [DateTime]::UtcNow -ge $startupCheckDueAt) {
            if ($startupCheckIdx -ge $versionManifestUrls.Count) {
                $startupCheckDone = $true
                if ($startupCheckBestMeta) {
                    try { $trayIcon.ShowBalloonTip(5000, "Server Update Available (v$($startupCheckBestMeta.latestVersion))", "Right-click Tray Icon -> Check for Server Update", [System.Windows.Forms.ToolTipIcon]::Info) } catch {}
                }
            } else {
                try {
                    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
                    $startupCheckClient = New-Object System.Net.WebClient
                    $u = $versionManifestUrls[$startupCheckIdx]
                    $startupCheckTask = $startupCheckClient.DownloadStringTaskAsync("$u`?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())")
                } catch {
                    $startupCheckIdx++
                    $startupCheckTask = $null
                }
            }
        } elseif ($null -ne $startupCheckTask -and $startupCheckTask.IsCompleted) {
            try {
                if (-not $startupCheckTask.IsFaulted -and -not $startupCheckTask.IsCanceled) {
                    $meta = $startupCheckTask.Result | ConvertFrom-Json
                    if ($meta -and $meta.latestVersion -and ((Compare-SemverStr $meta.latestVersion $startupCheckBestVer) -gt 0)) {
                        $startupCheckBestVer = [string]$meta.latestVersion
                        $startupCheckBestMeta = $meta
                    }
                }
            } catch {}
            try { if ($startupCheckClient) { $startupCheckClient.Dispose() } } catch {}
            $startupCheckClient = $null
            $startupCheckTask = $null
            $startupCheckIdx++
        }
    }

    if ($pendingSync -and $pendingSync.IsCompleted) {
        $didWork = $true
        try {
            $ctx = $pendingSync.GetAwaiter().GetResult()
            $pendingSync = $listenerSync.GetContextAsync()
            Handle-SyncHttp $ctx
        } catch {
            if (-not $listenerSync -or -not $listenerSync.IsListening) { $pendingSync = $null }
            else { try { $pendingSync = $listenerSync.GetContextAsync() } catch { $pendingSync = $null } }
        }
    }

    if ($pendingPrint -and $pendingPrint.IsCompleted) {
        $didWork = $true
        try {
            $ctx = $pendingPrint.GetAwaiter().GetResult()
            $pendingPrint = $listenerPrint.GetContextAsync()
            Handle-PrintHttp $ctx
        } catch {
            if (-not $listenerPrint -or -not $listenerPrint.IsListening) { $pendingPrint = $null }
            else { try { $pendingPrint = $listenerPrint.GetContextAsync() } catch { $pendingPrint = $null } }
        }
    }

    if (-not $pendingSync -and -not $pendingPrint) { break }
    if (-not $didWork) { Start-Sleep -Milliseconds 20 }
}

try { [PharPlusLanHub]::Stop() } catch {}
try { $trayIcon.Visible = $false; $trayIcon.Dispose() } catch {}
try { if ($listenerSync) { $listenerSync.Close() } } catch {}
try { if ($listenerPrint) { $listenerPrint.Close() } } catch {}
