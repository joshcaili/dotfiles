tell application "System Events"
    set frontAppName to name of first application process whose frontmost is true
end tell
return frontAppName