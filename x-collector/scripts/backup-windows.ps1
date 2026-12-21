# Local Windows PostgreSQL backup. No passwords or URLs on command line.
# Run from the x-collector folder: npm run db:backup:windows
param(
  [string]$BackupDir = "",
  [ValidateRange(1, 365)][int]$Keep = 7
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
if (-not $BackupDir) { $BackupDir = Join-Path (Split-Path $PSScriptRoot -Parent) "backups" }
if (-not $env:DATABASE_URL) { throw "DATABASE_URL is required (load your local .env into the process environment)." }
foreach ($tool in @("pg_dump","pg_restore")) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool not found. Install PostgreSQL client tools and add them to PATH." }
}
$remote = [string]$env:X_BACKUP_RCLONE_REMOTE
if ($remote -and -not (Get-Command rclone -ErrorAction SilentlyContinue)) { throw "X_BACKUP_RCLONE_REMOTE is set but rclone is not installed." }
$uri = [Uri]$env:DATABASE_URL
if ($uri.Scheme -ne "postgresql" -and $uri.Scheme -ne "postgres") { throw "DATABASE_URL must be a PostgreSQL URI" }
$previous = @{}
foreach ($key in @("PGHOST","PGPORT","PGUSER","PGDATABASE","PGPASSWORD")) { $previous[$key] = [Environment]::GetEnvironmentVariable($key,"Process") }
$partial = ""
$checksumPartial = ""
$remoteTemp = ""
try {
  $auth = $uri.UserInfo.Split(":",2)
  $env:PGHOST = $uri.Host
  $env:PGPORT = [string]$(if ($uri.IsDefaultPort) { 5432 } else { $uri.Port })
  $env:PGUSER = [Uri]::UnescapeDataString($auth[0])
  $env:PGPASSWORD = $(if ($auth.Length -eq 2) { [Uri]::UnescapeDataString($auth[1]) } else { "" })
  $env:PGDATABASE = [Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart("/"))
  if (-not $env:PGDATABASE -or -not $env:PGUSER) { throw "DATABASE_URL must contain database and username" }

  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
  $BackupDir = (Resolve-Path -LiteralPath $BackupDir).Path
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmss-fff")
  $name = "x-collector-$stamp.dump"
  $final = Join-Path $BackupDir $name
  $checksumFinal = "$final.sha256"
  $partial = "$final.partial"
  $checksumPartial = "$checksumFinal.partial"
  $remoteTemp = Join-Path $BackupDir "$name.remote-verify"

  Write-Output "Creating PostgreSQL custom-format backup."
  & pg_dump --format=custom --no-owner --no-acl --file $partial
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }
  if (-not (Test-Path -LiteralPath $partial) -or (Get-Item -LiteralPath $partial).Length -le 0) { throw "The backup is missing or empty" }
  & pg_restore --list $partial | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "pg_restore failed to inspect backup" }

  $digest = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
  [System.IO.File]::WriteAllText($checksumPartial, "$digest  $name" + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $partial -Destination $final -ErrorAction Stop
  $partial = ""
  Move-Item -LiteralPath $checksumPartial -Destination $checksumFinal -ErrorAction Stop
  $checksumPartial = ""

  if ($remote) {
    # Use an independently verified rclone crypt remote when encryption at rest is required.
    $remoteBase = $remote.TrimEnd("/")
    & rclone copyto $final "$remoteBase/$name"
    if ($LASTEXITCODE -ne 0) { throw "rclone failed to upload archive" }
    & rclone copyto $checksumFinal "$remoteBase/$name.sha256"
    if ($LASTEXITCODE -ne 0) { throw "rclone failed to upload checksum sidecar" }
    & rclone copyto "$remoteBase/$name" $remoteTemp
    if ($LASTEXITCODE -ne 0) { throw "Could not download remote archive for byte verification" }
    $remoteDigest = (Get-FileHash -LiteralPath $remoteTemp -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($remoteDigest -ne $digest) { throw "Remote archive SHA-256 does not match local archive" }
    Remove-Item -LiteralPath $remoteTemp -Force
    & rclone copyto "$remoteBase/$name.sha256" $remoteTemp
    if ($LASTEXITCODE -ne 0) { throw "Could not download remote checksum for byte verification" }
    $localSidecarDigest = (Get-FileHash -LiteralPath $checksumFinal -Algorithm SHA256).Hash
    $remoteSidecarDigest = (Get-FileHash -LiteralPath $remoteTemp -Algorithm SHA256).Hash
    if ($remoteSidecarDigest -ne $localSidecarDigest) { throw "Remote checksum sidecar differs from local sidecar" }
    Remove-Item -LiteralPath $remoteTemp -Force
  }

  # Prune only after any configured remote transfer and byte verification succeed.
  Get-ChildItem -LiteralPath $BackupDir -Filter "x-collector-*.dump" -File |
    Sort-Object LastWriteTimeUtc -Descending | Select-Object -Skip $Keep |
    ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Force
      $sidecar = "$($_.FullName).sha256"
      if (Test-Path -LiteralPath $sidecar) { Remove-Item -LiteralPath $sidecar -Force }
    }
  Write-Output "X_COLLECTOR_BACKUP_OK archive=$name checksum_sha256=$digest remote_copy=$(if ($remote) { 'verified' } else { 'not_configured' })"
  if (-not $remote) { Write-Warning "No off-host copy was configured. This archive remains local only." }
}
finally {
  foreach ($temp in @($partial,$checksumPartial,$remoteTemp)) {
    if ($temp -and (Test-Path -LiteralPath $temp)) { Remove-Item -LiteralPath $temp -Force }
  }
  foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key,$previous[$key],"Process") }
}
