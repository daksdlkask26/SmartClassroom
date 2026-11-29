@echo off
rem Goi script Node cung thu muc. Dung tren Windows: firmware\script\sync.bat [--force]
rem File .bat khong bi chinh sach ExecutionPolicy cua PowerShell chan nhu file .ps1.
where node >nul 2>&1
if errorlevel 1 (
  echo Loi: can cai Node.js 22 tro len ^(https://nodejs.org^).
  exit /b 1
)
node "%~dp0sync-sketch.cjs" %*
