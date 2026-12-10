<#
.SYNOPSIS
  Creates a timestamped, compressed MySQL backup of Kestrel HR and prunes old snapshots.
.EXAMPLE
  .\scripts\backup_mysql.ps1 -RetentionDays 14
#>
param(
    [string]$BackupDir = "$PSScriptRoot\..\backups",
    [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"

# Load .env variables from project root
$ProjectRoot = Resolve-Path "$PSScriptRoot\.."
$EnvFile = Join-Path $ProjectRoot ".env"
if (Test-Path $EnvFile) {
    Get-Content $EnvFile | ForEach-Object {
        if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
            $k = $Matches[1].Trim()
            $v = $Matches[2].Trim().Trim('"').Trim("'")
            if (-not [Environment]::GetEnvironmentVariable($k)) {
                [Environment]::SetEnvironmentVariable($k, $v, "Process")
            }
        }
    }
}

$DbHost = if ($env:MYSQL_HOST) { $env:MYSQL_HOST } else { "127.0.0.1" }
$DbPort = if ($env:MYSQL_PORT) { $env:MYSQL_PORT } else { "3306" }
$DbUser = if ($env:MYSQL_USER) { $env:MYSQL_USER } else { "kestrel_app" }
$DbPass = $env:MYSQL_PASSWORD
$DbName = if ($env:MYSQL_DATABASE) { $env:MYSQL_DATABASE } else { "kestrel_hr" }

$Mysqldump = Get-Command mysqldump -ErrorAction SilentlyContinue
if (-not $Mysqldump) {
    $Fallback = "C:\Users\ADMIN\MySQL\mysql-8.4.9-winx64\bin\mysqldump.exe"
    if (Test-Path $Fallback) {
        $MysqldumpPath = $Fallback
    } else {
        throw "mysqldump not found in PATH or $Fallback"
    }
} else {
    $MysqldumpPath = $Mysqldump.Source
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$Timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$SqlFile = Join-Path $BackupDir "${DbName}_${Timestamp}.sql"
$ZipFile = "${SqlFile}.zip"

Write-Host "[Backup] Dumping database '$DbName' from ${DbHost}:${DbPort}..."
$env:MYSQL_PWD = $DbPass
try {
    & $MysqldumpPath `
        --host=$DbHost `
        --port=$DbPort `
        --user=$DbUser `
        --single-transaction `
        --no-tablespaces `
        --routines `
        --triggers `
        --hex-blob `
        --set-gtid-purged=OFF `
        --result-file=$SqlFile `
        $DbName
    if ($LASTEXITCODE -ne 0) {
        throw "mysqldump failed with exit code $LASTEXITCODE"
    }
} finally {
    Remove-Item Env:\MYSQL_PWD -ErrorAction SilentlyContinue
}

Compress-Archive -Path $SqlFile -DestinationPath $ZipFile -Force
Remove-Item $SqlFile -Force

$Cutoff = (Get-Date).AddDays(-$RetentionDays)
$Pruned = Get-ChildItem -Path $BackupDir -Filter "${DbName}_*.sql.zip" | Where-Object { $_.LastWriteTime -lt $Cutoff }
$Pruned | Remove-Item -Force

$SizeKB = [Math]::Round((Get-Item $ZipFile).Length / 1KB, 2)
Write-Host "[Backup] Created $ZipFile ($SizeKB KB). Pruned $($Pruned.Count) backup(s) older than $RetentionDays days."
