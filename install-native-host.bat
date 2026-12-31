@echo off
setlocal
set "HOST_NAME=com.leadextractor.server"
set "MANIFEST=C:\xampp\htdocs\Extension\Lead-Market-Pro\lead-extractor\com.leadextractor.server.json"
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\%HOST_NAME%" /ve /t REG_SZ /d "%MANIFEST%" /f
if errorlevel 1 (
  echo Failed to register the Native Messaging host.
  exit /b 1
)
echo Native Messaging host registered for Chrome.
