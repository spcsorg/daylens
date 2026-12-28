set folderPath to do shell script "dirname " & quoted form of (POSIX path of (path to me))
try
	do shell script quoted form of (folderPath & "/parts/close.sh")
	activate
	display dialog "Daylens TEST and its server are closed." with title "Daylens Enterprise TEST" buttons {"OK"} default button 1 giving up after 4
on error message
	activate
	display dialog message with title "Daylens Enterprise TEST" buttons {"OK"} default button 1 with icon stop
end try
