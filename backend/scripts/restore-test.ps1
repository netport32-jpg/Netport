# Proves that a downloaded backup can be restored, on this computer. See docs/BACKUP_AND_RESTORE.md.
#
#   powershell -File backend\scripts\restore-test.ps1 [-Copies <folder with the two .gpg files>] [-ReleaseTest]
#
# -ReleaseTest: also runs the database changes of the next release on the restored copy and checks them.
#
# - The temporary database lives in memory only, has no internet and no open port, and is always removed.
# - The keys are typed into a hidden box. They are not saved, not printed and not part of any command line.
# - It never connects to the live database.
param(
  [string]$Copies = (Join-Path $env:USERPROFILE 'Downloads'),
  [string]$Image = 'netport-backup:dev',
  [switch]$ReleaseTest
)
$ErrorActionPreference = 'Stop'

function Read-Key([string]$Title, [string]$Hint) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $form = New-Object Windows.Forms.Form -Property @{ Text = $Title; Width = 520; Height = 190; StartPosition = 'CenterScreen'; TopMost = $true; FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false }
  $label = New-Object Windows.Forms.Label -Property @{ Text = $Hint; Left = 15; Top = 12; Width = 480; Height = 40 }
  $box = New-Object Windows.Forms.TextBox -Property @{ Left = 15; Top = 58; Width = 475; UseSystemPasswordChar = $true }
  $count = New-Object Windows.Forms.Label -Property @{ Text = '0 characters'; Left = 15; Top = 90; Width = 200 }
  $ok = New-Object Windows.Forms.Button -Property @{ Text = 'OK'; Left = 415; Top = 105; DialogResult = 'OK' }
  $box.Add_TextChanged({ $count.Text = "$($box.Text.Trim().Length) characters" }.GetNewClosure())
  $form.Controls.AddRange(@($label, $box, $count, $ok))
  $form.AcceptButton = $ok
  try {
    if ($form.ShowDialog() -ne 'OK') { throw 'Cancelled. Nothing was restored.' }
    return $box.Text.Trim()
  } finally { $form.Dispose() }
}

function Test-Key([string]$Name, [string]$Value) {
  $bytes = 0
  try { $bytes = [Convert]::FromBase64String($Value).Length } catch { }
  if ($bytes -ne 32) { throw "$Name does not look right: it has $($Value.Length) characters, and a full key normally has 44. Nothing was restored." }
}

$id = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$name = "netport-restore-$id"
$code = 1
$started = $false
try {
  $dump = Get-ChildItem -LiteralPath $Copies -Filter 'netport-*.dump.gpg' -File | Sort-Object Name | Select-Object -Last 1
  if (-not $dump) { throw "No file named netport-....dump.gpg in $Copies." }
  $base = $dump.Name -replace '\.dump\.gpg$', ''
  $json = Join-Path $Copies "$base.json.gpg"
  if (-not (Test-Path -LiteralPath $json)) { throw "$base.json.gpg is missing from $Copies. Download both files." }
  docker image inspect $Image --format 'ok' | Out-Null
  if ($LASTEXITCODE) { throw 'Docker is not running, or the backup image has not been built.' }
  Write-Host "Copy: $base"

  # Set beforehand only when the script itself is being tested.
  if (-not $env:BACKUP_ENCRYPTION_KEY) { $env:BACKUP_ENCRYPTION_KEY = Read-Key 'Key 1 of 2: NetPort backup key' 'Paste the SAVED "NetPort backup key" from your password manager.' }
  Test-Key 'The backup key' $env:BACKUP_ENCRYPTION_KEY
  if (-not $env:DATA_ENCRYPTION_KEY) { $env:DATA_ENCRYPTION_KEY = Read-Key 'Key 2 of 2: DATA_ENCRYPTION_KEY' 'Paste the SAVED live DATA_ENCRYPTION_KEY from your password manager. Do not copy it from Render.' }
  Test-Key 'DATA_ENCRYPTION_KEY' $env:DATA_ENCRYPTION_KEY

  Write-Host 'Starting the closed temporary database...'
  $started = $true
  $env:POSTGRES_PASSWORD = [Guid]::NewGuid().ToString('N')
  docker network create --internal $name | Out-Null
  if ($LASTEXITCODE) { throw 'The closed network could not be created.' }
  docker run -d --rm --name $name --network $name --user postgres --entrypoint docker-entrypoint.sh --tmpfs '/var/lib/postgresql/data:uid=70,gid=70,mode=0700' -e POSTGRES_PASSWORD $Image postgres | Out-Null
  if ($LASTEXITCODE) { throw 'The temporary database did not start.' }
  $ready = $false
  foreach ($i in 1..40) {
    # -h: the server that runs during first-time setup does not listen on the network.
    docker exec $name pg_isready -q -h 127.0.0.1 -U postgres
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'The temporary database did not become ready.' }

  # An owner without special rights, like the one the hosting company gives.
  docker exec $name psql -q -v ON_ERROR_STOP=1 -U postgres -c "create role keeper login password '$($env:POSTGRES_PASSWORD)' nosuperuser nobypassrls$(if ($ReleaseTest) { ' createrole' })" -c 'create database copy owner keeper'
  if ($LASTEXITCODE) { throw 'The empty database could not be created.' }

  Write-Host 'Restoring and checking...'
  $env:RESTORE_DATABASE_URL = "postgres://keeper:$($env:POSTGRES_PASSWORD)@${name}:5432/copy"
  docker run --rm --name "$name-tool" --network $name --tmpfs '/tmp:mode=1777' -v "$($dump.FullName):/copies/$base.dump.gpg:ro" -v "${json}:/copies/$base.json.gpg:ro" -e RESTORE_DATABASE_URL -e BACKUP_ENCRYPTION_KEY -e DATA_ENCRYPTION_KEY $Image node scripts/restore-db.mjs "/copies/$base"
  $code = $LASTEXITCODE
  if ($code -eq 0 -and $ReleaseTest) {
    # The keys are no longer needed: this step does not get them.
    Remove-Item Env:BACKUP_ENCRYPTION_KEY, Env:DATA_ENCRYPTION_KEY
    Write-Host 'Testing the database changes on the copy...'
    $env:RELEASE_TEST_DATABASE_URL = $env:RESTORE_DATABASE_URL
    $backend = Split-Path $PSScriptRoot
    docker run --rm --name "$name-tool" --network $name -v "${backend}\scripts:/app/scripts:ro" -v "${backend}\drizzle:/app/drizzle:ro" -e RELEASE_TEST_DATABASE_URL $Image node scripts/release-test.mjs
    $code = $LASTEXITCODE
  }
} catch {
  Write-Host "STOPPED: $($_.Exception.Message)" -ForegroundColor Red
} finally {
  Remove-Item Env:BACKUP_ENCRYPTION_KEY, Env:DATA_ENCRYPTION_KEY, Env:POSTGRES_PASSWORD, Env:RESTORE_DATABASE_URL, Env:RELEASE_TEST_DATABASE_URL -ErrorAction SilentlyContinue
  if ($started) {
    # Exact names made by this run only.
    foreach ($c in "$name-tool", $name) { if (docker ps -aq --filter "name=^$c$") { docker rm -f -v $c | Out-Null } }
    if (docker network ls -q --filter "name=^$name$") { docker network rm $name | Out-Null }
    if ((docker ps -aq --filter "name=^$name") -or (docker network ls -q --filter "name=^$name")) { Write-Host "Could not remove everything named $name. Remove it in Docker Desktop." -ForegroundColor Red }
    else { Write-Host 'The temporary database has been removed.' }
  }
}
exit $code
