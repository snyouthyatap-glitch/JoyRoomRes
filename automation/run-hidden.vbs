' Runs the Naver sync without a console window (used by the scheduled task).
' wscript.exe //B //Nologo run-hidden.vbs <node.exe> <naver-club-sync.js> [more options, e.g. --if-due]
Dim args, cmd, i
Set args = WScript.Arguments
cmd = """" & args(0) & """ --use-system-ca """ & args(1) & """ --headless"
For i = 2 To args.Count - 1
  cmd = cmd & " " & args(i)
Next
CreateObject("WScript.Shell").Run cmd, 0, True
