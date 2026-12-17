@echo off
"%~dp0node.exe" "%~dp0start.cjs"
if errorlevel 1 pause
