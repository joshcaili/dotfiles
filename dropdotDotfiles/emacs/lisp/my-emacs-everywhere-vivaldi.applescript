use framework "AppKit"
use scripting additions

on run arguments
	if (count of arguments) is greater than 0 then
		set mode to item 1 of arguments
		if mode is in {"focus", "focus-and-paste", "selection"} then
			set sourceTitle to ""
			if (count of arguments) is greater than 2 then set sourceTitle to item 3 of arguments
			return my useSourceApp(mode, item 2 of arguments, sourceTitle)
		end if
	end if
	set windowTitle to ""
	set windowGeometry to {}
	set fieldText to ""
	set appBundleID to ""
	tell application "System Events"
		set frontPID to unix id of first application process whose frontmost is true
		set frontProcess to a reference to first application process whose unix id is frontPID
		set appName to name of frontProcess
		try
			set bundleValue to bundle identifier of frontProcess
			if bundleValue is not missing value then set appBundleID to bundleValue
		end try
		if appBundleID is "" then
			set appID to "pid:" & (frontPID as text)
		else
			set appID to "bundle:" & appBundleID
		end if
		set frontWindow to a reference to front window of frontProcess
		try
			set windowTitle to (name of frontWindow) as text
		end try
		try
			set windowGeometry to (position of frontWindow) & (size of frontWindow)
		end try
	end tell
	set isVivaldi to appBundleID is "com.vivaldi.Vivaldi" or appBundleID starts with "com.vivaldi.Vivaldi.app."
	-- A call without arguments reads just the Vivaldi field for existing callers.
	if (count of arguments) is 0 then
		if isVivaldi then return my readVivaldiField(frontProcess)
		return ""
	end if
	if mode is "capture" then
		set fieldText to my readSelection(frontProcess, isVivaldi)
	end if
	return my packResponse(appName, appID, windowTitle, windowGeometry, fieldText, item 2 of arguments)
end run

on useSourceApp(mode, appID, sourceTitle)
	set appBundleID to ""
	tell application "System Events"
		try
			if appID starts with "bundle:" then
				set appBundleID to text 8 thru -1 of appID
				set sourceProcess to a reference to first application process whose bundle identifier is appBundleID
			else if appID starts with "pid:" then
				set appPID to (text 5 thru -1 of appID) as integer
				set sourceProcess to a reference to first application process whose unix id is appPID
			else
				-- Older frames saved only the process name. The shim name is shared.
				if appID is "" or appID is "app_mode_loader" then return ""
				set sourceProcesses to every application process whose name is appID
				if (count of sourceProcesses) is not 1 then return ""
				set sourceProcess to item 1 of sourceProcesses
			end if
			if mode is "selection" then
				if frontmost of sourceProcess then return my readSelection(sourceProcess, false)
			else
				set frontmost of sourceProcess to true
				if mode is "focus" then return "focused"
				set isVivaldi to appBundleID is "com.vivaldi.Vivaldi" or appBundleID starts with "com.vivaldi.Vivaldi.app."
				delay 0.1
				repeat 12 times
					if frontmost of sourceProcess then
						if not isVivaldi or my browserFieldReady(sourceProcess, sourceTitle) then
							if not (frontmost of sourceProcess) then return "unavailable"
							keystroke "v" using command down
							return "pasted"
						end if
					end if
					delay 0.04
				end repeat
			end if
		end try
	end tell
	if mode is "selection" then return ""
	return "unavailable"
end useSourceApp

on browserFieldReady(sourceProcess, sourceTitle)
	tell application "System Events"
		try
			if sourceTitle is not "" and (name of front window of sourceProcess) is not sourceTitle then return false
			set field to value of attribute "AXFocusedUIElement" of sourceProcess
			if (value of attribute "AXRole" of field) is not in {"AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"} then return false
			if exists (attribute "AXSubrole" of field) then
				if value of attribute "AXSubrole" of field is "AXSecureTextField" then return false
			end if
			return (settable of attribute "AXValue" of field) or (settable of attribute "AXSelectedTextRange" of field)
		end try
	end tell
	return false
end browserFieldReady

on readSelection(sourceProcess, captureVivaldiField)
	if captureVivaldiField then
		try
			return my readVivaldiField(sourceProcess)
		end try
		return ""
	end if
	tell application "System Events"
		try
			set focusedElement to value of attribute "AXFocusedUIElement" of sourceProcess
			if (exists attribute "AXSubrole" of focusedElement) then
				if value of attribute "AXSubrole" of focusedElement is "AXSecureTextField" then return ""
			end if
			set selectedText to value of attribute "AXSelectedText" of focusedElement
			if class of selectedText is text then return selectedText
		end try
	end tell
	-- Some apps expose selected text only through Copy. Ignore stale clipboard text.
	set pasteboard to current application's NSPasteboard's generalPasteboard()
	set originalCount to (pasteboard's changeCount()) as integer
	tell application "System Events"
		if not (frontmost of sourceProcess) then return ""
		keystroke "c" using command down
	end tell
	repeat 5 times
		if ((pasteboard's changeCount()) as integer) is not originalCount then
			set copiedText to pasteboard's stringForType:(current application's NSPasteboardTypeString)
			if copiedText is not missing value then return copiedText as text
		end if
		delay 0.04
	end repeat
	return ""
end readSelection

on packResponse(appName, appID, windowTitle, windowGeometry, fieldText, separator)
	set savedDelimiters to AppleScript's text item delimiters
	set AppleScript's text item delimiters to ","
	set geometryText to windowGeometry as text
	set AppleScript's text item delimiters to separator
	set response to {appName, appID, windowTitle, geometryText, fieldText} as text
	set AppleScript's text item delimiters to savedDelimiters
	return response
end packResponse

on browserSelectionMatches(selectedText, fieldText)
	-- Chromium may omit the separators between contenteditable paragraphs.
	set lineBreaks to current application's NSCharacterSet's characterSetWithCharactersInString:(linefeed & (character id 13))
	set selectionString to current application's NSString's stringWithString:selectedText
	set fieldString to current application's NSString's stringWithString:fieldText
	set selectionPieces to selectionString's componentsSeparatedByCharactersInSet:lineBreaks
	set fieldPieces to fieldString's componentsSeparatedByCharactersInSet:lineBreaks
	return (selectionPieces's componentsJoinedByString:"")'s isEqualToString:(fieldPieces's componentsJoinedByString:"") as boolean
end browserSelectionMatches

on readVivaldiField(frontProcess)
	tell application "System Events"
		set focusedField to value of attribute "AXFocusedUIElement" of frontProcess
		if focusedField is missing value then return ""
		set fieldRole to value of attribute "AXRole" of focusedField
		if fieldRole is not in {"AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"} then return ""
		if exists (attribute "AXSubrole" of focusedField) then
			if value of attribute "AXSubrole" of focusedField is "AXSecureTextField" then return ""
		end if
		if not ((settable of attribute "AXValue" of focusedField) or (settable of attribute "AXSelectedTextRange" of focusedField)) then return ""
		set fieldText to value of attribute "AXValue" of focusedField
		if class of fieldText is not text or fieldText is "" then return ""
		set selectedText to value of attribute "AXSelectedText" of focusedField
		if class of selectedText is text and selectedText is not "" then
			if my browserSelectionMatches(selectedText, fieldText) then return fieldText
			return selectedText
		end if

		-- Keep the source range selected so the normal return paste replaces it.
		if not (frontmost of frontProcess) then return ""
		keystroke "a" using command down
		repeat 5 times
			set selectedText to value of attribute "AXSelectedText" of focusedField
			if class of selectedText is text and selectedText is not "" then
				if my browserSelectionMatches(selectedText, fieldText) then return fieldText
			end if
			delay 0.04
		end repeat
	end tell
	return ""
end readVivaldiField
