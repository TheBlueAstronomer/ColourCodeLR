# Extracts per-column RGB averages for all 3 saturation bands + photographic patches
# from every lossless TIFF in calibration/renders/ into calibration/measurements.json
Add-Type -AssemblyName System.Drawing

$rendersDir = Join-Path $PSScriptRoot "renders"
$outJson = Join-Path $PSScriptRoot "measurements.json"

$files = Get-ChildItem -Path $rendersDir -Filter "*.tif*" | Sort-Object Name
if ($files.Count -eq 0) {
    Write-Error "No TIFF renders found in $rendersDir"
    exit 1
}

$result = [ordered]@{}
foreach ($f in $files) {
    $name = [System.IO.Path]::GetFileNameWithoutExtension($f.Name)
    $bmp = [System.Drawing.Bitmap]::FromFile($f.FullName)
    try {
        $w = $bmp.Width
        $h = $bmp.Height
        if ($w -ne 720 -or $h -ne 240) {
            Write-Warning "Skipping $name (unexpected size ${w}x${h}, expected 720x240)"
            continue
        }

        # Sample every 1° (360 columns at x = 0,2,4,...,718), averaging middle 20 rows of each band
        $bands = @(
            @(20, 40),    # Band 0: S=0.80 L=0.50
            @(80, 100),   # Band 1: S=0.45 L=0.45
            @(140, 160)   # Band 2: S=0.22 L=0.55
        )
        $bandData = @()
        foreach ($b in $bands) {
            $y0 = $b[0]; $y1 = $b[1]
            $cols = New-Object System.Collections.Generic.List[object]
            for ($deg = 0; $deg -lt 360; $deg++) {
                $x = $deg * 2
                $rs = 0; $gs = 0; $bs = 0; $n = 0
                for ($y = $y0; $y -lt $y1; $y += 2) {
                    $c = $bmp.GetPixel($x, $y)
                    $rs += $c.R; $gs += $c.G; $bs += $c.B; $n++
                }
                $cols.Add(@(
                    [Math]::Round($rs / $n, 2),
                    [Math]::Round($gs / $n, 2),
                    [Math]::Round($bs / $n, 2)
                ))
            }
            $bandData += ,$cols
        }

        # 8 photographic patches (x=360..719, 45px wide each, sample center 15px, y=200..220)
        $patches = @()
        for ($p = 0; $p -lt 8; $p++) {
            $x0 = 360 + $p * 45 + 15
            $rs = 0; $gs = 0; $bs = 0; $n = 0
            for ($x = $x0; $x -lt ($x0 + 15); $x += 3) {
                for ($y = 200; $y -lt 220; $y += 4) {
                    $c = $bmp.GetPixel($x, $y)
                    $rs += $c.R; $gs += $c.G; $bs += $c.B; $n++
                }
            }
            $patches += ,@(
                [Math]::Round($rs / $n, 2),
                [Math]::Round($gs / $n, 2),
                [Math]::Round($bs / $n, 2)
            )
        }

        $result[$name] = [ordered]@{
            bands = $bandData
            patches = $patches
        }
        Write-Host "Parsed $name"
    } finally {
        $bmp.Dispose()
    }
}

$json = $result | ConvertTo-Json -Depth 6 -Compress
[System.IO.File]::WriteAllText($outJson, $json, [System.Text.UTF8Encoding]::new($false))
Write-Host "Wrote $outJson ($($result.Count) renders)"
