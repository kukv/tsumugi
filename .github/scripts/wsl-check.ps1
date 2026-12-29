& {
  $down = "$env:USERPROFILE\Downloads"
  $exe = Get-ChildItem $PWD, $down, "$env:USERPROFILE\Desktop" -Recurse -Filter wsl-check.exe -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $exe) { Write-Host '前に展開した wsl-check.exe が見つかりません。そのフォルダへ cd してから、もう一度貼ってください。'; return }
  $dir = $exe.DirectoryName
  $new = Join-Path ([IO.Path]::GetTempPath()) ('wsl-check-' + [guid]::NewGuid())
  if (Get-Command gh -ErrorAction SilentlyContinue) { gh run download RUN_ID -R kukv/tsumugi -n wsl-check-js -D $new }
  if (-not (Test-Path "$new\wsl-check.js") -and (Test-Path "$down\wsl-check-js.zip")) { Expand-Archive "$down\wsl-check-js.zip" $new -Force }
  if (-not (Test-Path "$new\wsl-check.js")) { Write-Host 'gh で取れませんでした。ブラウザで https://github.com/kukv/tsumugi/actions/runs/RUN_ID を開き、下の Artifacts の wsl-check-js をダウンロードのフォルダに落としてから、もう一度貼ってください。'; return }
  Move-Item "$new\wsl-check.js" "$dir\wsl-check.js" -Force
  $env:BUN_BE_BUN = '1'
  try { & $exe.FullName "$dir\wsl-check.js" --sandbox } finally { Remove-Item Env:BUN_BE_BUN }
}
