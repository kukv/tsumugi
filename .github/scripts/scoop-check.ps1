# Scoop で前の版を入れて開き、新しい版に更新しても開けることを、本物の Scoop で確かめる(.github/workflows/scoop-check.yml)。
# まっさらな Windows の runner で流す。Scoop とアプリを利用者の場所に入れるので、手元では流さない。
# MANIFEST: 新しい版の定義。空なら、main の bucket/tsumugi.json(公開済みの最新の版)。
# RECORDS: 画面の写真を置くフォルダ。
# 前の版は、main の定義の履歴から、新しい版と違ういちばん新しいものを選ぶ(main の定義がもう新しい版でも成り立つように)。

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# git が出す定義の日本語を壊さない
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# installer は中身を固定する。installer が取ってくる Scoop の本体は、利用者と同じ最新のもの
$installerCommit = 'e983215f03f87e63e341337fe106fb5fc9c35bd1'
$installerHash = '4d2e09ddc6deba5268dc8125f5234c16327cc3f39b104172e91fe3838ac9c639'

$port = 9333 # scoop-check.yml がポリシーで開ける番号
$scoopDir = Join-Path $env:USERPROFILE 'scoop'
$appDir = Join-Path $scoopDir 'apps\tsumugi'
$shortcut = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\Scoop Apps\tsumugi.lnk'
$bucket = Join-Path $env:RUNNER_TEMP 'tsumugi-bucket'

function Invoke-Checked([string]$file, [string[]]$arguments) {
  & $file @arguments | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "$file $arguments が終了コード $LASTEXITCODE で終わりました" }
}

function Get-MainManifest([string]$commit) {
  $text = (git show "${commit}:bucket/tsumugi.json") -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "$commit の定義を読めません" }
  return $text
}

function Get-Version([string]$manifest) { return ($manifest | ConvertFrom-Json).version }

# 手元の bucket の定義を替えてコミットする
function Publish-Manifest([string]$manifest) {
  [System.IO.File]::WriteAllText((Join-Path $bucket 'bucket\tsumugi.json'), "$manifest`n")
  Invoke-Checked git @('-C', $bucket, 'add', '.')
  Invoke-Checked git @('-C', $bucket, '-c', 'user.name=check', '-c', 'user.email=check', 'commit', '-q', '-m', (Get-Version $manifest))
}

# scoop.ps1 をここで動かすと、上の ErrorActionPreference が効いてしまうので、別のプロセスで動かす
function Invoke-Scoop([string[]]$arguments) {
  Write-Host "::group::scoop $arguments"
  try { Invoke-Checked (Join-Path $scoopDir 'shims\scoop.cmd') $arguments } finally { Write-Host '::endgroup::' }
}

# Scoop が入れた場所から動いているプロセス。1 つも無いことがあるので、受け取る側で @() に入れる
function Get-AppProcess {
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$appDir\", 'OrdinalIgnoreCase') }
}

# 入っている版が $version で、スタートメニューから開くと画面が出ることを確かめ、アプリを閉じる
function Assert-Opens([string]$version) {
  $installed = Split-Path -Leaf (Get-Item (Join-Path $appDir 'current')).Target
  if ($installed -ne $version) { throw "入っている版が $installed です($version のはず)" }
  if (-not (Test-Path $shortcut)) { throw "$shortcut がありません" }

  Write-Host "$version をスタートメニューから開く"
  Invoke-Item $shortcut
  try {
    node (Join-Path $PSScriptRoot 'scoop-screen.mjs') $port (Join-Path $env:RECORDS "$version.png")
    if ($LASTEXITCODE -ne 0) { throw "$version の画面が出ません" }
    # launcher.exe は current から動き、そこから起こされる bun.exe は版のフォルダから動く
    $app = @(Get-AppProcess | Where-Object ExecutablePath -eq "$appDir\$version\bin\bun.exe")
    if ($app.Count -eq 0) { throw "$version のアプリが動いていません" }
  } finally {
    Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'launcher.exe', 'bun.exe', 'msedgewebview2.exe' } |
      Select-Object ProcessId, ParentProcessId, Name, ExecutablePath | Format-Table -AutoSize | Out-String -Width 300 | Write-Host
  }

  # 窓を閉じたのと同じ合図を送る(動いたままだと、scoop が更新を断る)
  $app | ForEach-Object { taskkill /PID $_.ProcessId | Out-Host }
  for ($i = 0; @(Get-AppProcess).Count -gt 0; $i++) {
    if ($i -ge 60) { throw "$version が終わりません" }
    Start-Sleep -Seconds 1
  }
  Write-Host "OK: $version が開いた"
}

New-Item -ItemType Directory -Force -Path $env:RECORDS, (Join-Path $bucket 'bucket') | Out-Null

$new = if ($env:MANIFEST) { $env:MANIFEST.TrimEnd() } else { Get-MainManifest 'origin/main' }
$old = $null
foreach ($commit in @(git log --format=%H origin/main -- bucket/tsumugi.json)) {
  $manifest = Get-MainManifest $commit
  if ((Get-Version $manifest) -ne (Get-Version $new)) { $old = $manifest; break }
}
if ($null -eq $old) { throw '前の版の定義が main の履歴にありません' }
Write-Host "前の版 $(Get-Version $old) → 新しい版 $(Get-Version $new)"

$installer = Join-Path $env:RUNNER_TEMP 'install-scoop.ps1'
Invoke-WebRequest "https://raw.githubusercontent.com/ScoopInstaller/Install/$installerCommit/install.ps1" -OutFile $installer
$hash = (Get-FileHash -Algorithm SHA256 $installer).Hash
if ($hash -ne $installerHash) { throw "Scoop の installer のハッシュが違います: $hash" }
# runner は管理者なので、-RunAsAdmin が無いと断られる
Invoke-Checked pwsh @('-NoProfile', '-File', $installer, '-RunAsAdmin')

Invoke-Checked git @('init', '-q', '-b', 'main', $bucket)
Publish-Manifest $old
Invoke-Scoop @('bucket', 'add', 'tsumugi', "file:///$($bucket -replace '\\', '/')")
Invoke-Scoop @('install', 'tsumugi/tsumugi')
Assert-Opens (Get-Version $old)

$new = $new -replace '"hash": "[0-9a-f]{64}"', ('"hash": "' + '0' * 64 + '"')
Publish-Manifest $new
Invoke-Scoop @('update')
Invoke-Scoop @('update', 'tsumugi')
Assert-Opens (Get-Version $new)
