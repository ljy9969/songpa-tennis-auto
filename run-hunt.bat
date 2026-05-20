@echo off
REM Hunt schedule: triggers on weekday 10:00-18:00 every 30 min. Runs headless.
cd /d "D:\source\JEON2\songpa-tennis-auto"
if not exist logs mkdir logs
REM Short-circuit: if this month's cap is met and notification already sent, skip entirely.
REM This silences the 30-min cycle until next month's reception day (state resets on _sch_sym change).
"C:\Program Files\nodejs\node.exe" scripts\cap-check.js
if %errorlevel% equ 99 exit /b 0
REM Prune today's lines from hunt.log before this cycle (keeps yesterday-and-earlier).
REM Redirect prune-log status to a SEPARATE file (logs\prune.log). Redirecting to hunt.log
REM would make cmd hold hunt.log open, causing EBUSY when prune-log truncates it.
"C:\Program Files\nodejs\node.exe" scripts\prune-log.js logs\hunt.log >> "logs\prune.log" 2>&1
set CANCEL_HUNT=true
"C:\Program Files\nodejs\node.exe" index.js >> "logs\hunt.log" 2>&1
