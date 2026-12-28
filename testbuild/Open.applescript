set folderPath to do shell script "dirname " & quoted form of (POSIX path of (path to me))
set progress description to "Starting Daylens Enterprise TEST"
set progress additional description to "The first time takes about half a minute."
try
	do shell script quoted form of (folderPath & "/parts/open.sh")
on error message
	activate
	display dialog message with title "Daylens Enterprise TEST" buttons {"OK"} default button 1 with icon stop
end try
