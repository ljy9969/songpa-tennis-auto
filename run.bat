@echo off
REM Monthly schedule: triggers on weekday 09:55. index.js decides if today is reception date.
cd /d "D:\source\JEON2\songpa-tennis-auto"
if not exist logs mkdir logs
REM Prune monthly.log to last 2 days. Output goes to a SEPARATE file (prune.log) to avoid EBUSY.
"C:\Program Files\nodejs\node.exe" scripts\prune-log.js logs\monthly.log >> "logs\prune.log" 2>&1
"C:\Program Files\nodejs\node.exe" index.js >> "logs\monthly.log" 2>&1
