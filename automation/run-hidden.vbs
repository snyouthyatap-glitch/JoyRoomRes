' Runs the Naver sync without a console window (used by the scheduled task).
' wscript.exe //B //Nologo run-hidden.vbs <node.exe> <naver-club-sync.js>
Dim args, cmd
Set args = WScript.Arguments
cmd = """" & args(0) & """ --use-system-ca """ & args(1) & """ --headless"
CreateObject("WScript.Shell").Run cmd, 0, True
