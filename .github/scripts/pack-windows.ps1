# TS 版の Windows のビルドから、Scoop で配る置くだけの zip(tsumugi-<版>-windows-x64.zip)を作る。
# 先に mise run build を流しておく。
#
# backend/build/stable-win-x64/tsumugi/ はセットアップの自己展開の exe で、本物のアプリではない。
# 展開したアプリの木は、更新の仕組み用の backend/artifacts/stable-win-x64-tsumugi.tar.zst に入っている
# (一番上のフォルダは tsumugi/)。これを展開して zip にかけ直す。
#
# -Headless を付けると、WSL の中で動かす画面なしの tsumugi(Linux x64)を作って wsl/ に入れる(zip は 80 MB ほど大きくなる)。
# 版は、アプリと同じ backend/package.json から入る。WSL を使えるようにするまで(backend/src/main/wsl/wsl.ts)、リリースでは付けない。
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [switch]$Headless
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = Resolve-Path (Join-Path $PSScriptRoot '../..')
$archive = Join-Path $root 'backend/artifacts/stable-win-x64-tsumugi.tar.zst'
if (-not (Test-Path $archive)) {
  throw "$archive がありません(先に mise run build を流す)"
}

# PATH の先に Git の tar が来ることがあり、それは zstd を読めない。Windows に付いている bsdtar を絶対パスで呼ぶ
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("tsumugi-pack-" + [System.Guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
try {
  & $tar -xf $archive -C $work
  if ($LASTEXITCODE -ne 0) {
    throw "tar の展開に失敗しました(終了コード $LASTEXITCODE)"
  }

  $app = Join-Path $work 'tsumugi'
  foreach ($required in 'bin\launcher.exe', 'bin\bun.exe', 'Resources\main.js') {
    if (-not (Test-Path (Join-Path $app $required) -PathType Leaf)) {
      throw "展開した木に tsumugi\$required がありません"
    }
  }

  if ($Headless) {
    $entry = Join-Path $root 'backend/src/main/headless.ts'
    $exe = Join-Path $app 'wsl\tsumugi-headless'
    New-Item -ItemType Directory -Path (Split-Path $exe) | Out-Null
    bun build --compile --target=bun-linux-x64 $entry --outfile $exe
    if ($LASTEXITCODE -ne 0) {
      throw "画面なしの tsumugi を作れません(終了コード $LASTEXITCODE)"
    }
    # 名前に .exe などを付けられていないか、Linux の実行ファイル(ELF)かを確かめる
    $head = [System.IO.File]::OpenRead($exe)
    try {
      if ($head.ReadByte() -ne 0x7F -or $head.ReadByte() -ne 0x45) {
        throw "$exe が Linux の実行ファイルではありません"
      }
    } finally {
      $head.Dispose()
    }
  }

  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  $zip = Join-Path (Resolve-Path $OutDir) "tsumugi-$Version-windows-x64.zip"
  Remove-Item -Force -ErrorAction SilentlyContinue $zip
  # フォルダそのものを渡すので、zip の一番上のフォルダは tsumugi/ になる(Scoop の extract_dir)
  Compress-Archive -Path $app -DestinationPath $zip

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $z = [System.IO.Compression.ZipFile]::OpenRead($zip)
  try {
    $names = @($z.Entries | ForEach-Object { $_.FullName -replace '\\', '/' })
    Write-Host "=== $zip ==="
    $z.Entries | Select-Object FullName, Length | Format-Table -AutoSize | Out-String -Width 400 | Write-Host
  } finally {
    $z.Dispose()
  }
  if ($names -notcontains 'tsumugi/bin/launcher.exe') {
    throw "zip に tsumugi/bin/launcher.exe がありません"
  }
  Write-Host "created: $zip"
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $work
}
