' Starts the sync status tray icon without a console window (used by the Startup shortcut).
Dim folder
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File """ & folder & "\sync-tray.ps1""", 0, False
