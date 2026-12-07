import AppKit
import ApplicationServices
import Carbon.HIToolbox

private struct Request: Decodable {
    let id: Int
    let target: Int?
    let text: String?
    let expiresAt: Double?
    let original: String?
}

private struct Reply: Encodable {
    enum Status: String, Encodable {
        case ok, fallback, captureUnavailable, restored, pasted
        case expired, targetExpired, windowUnavailable, emacsFocused, fieldUnavailable, sourceChanged
        case selectionUnavailable, pasteUnavailable, pasteUnconfirmed, multilineAddress
    }

    let id: Int
    let status: Status
    var name: String?
    var appID: String?
    var title: String?
    var geometry: [Int]?
    var text: String?
    var target: Int?
    var address: Bool?
    var wholeField: Bool?
}

private struct SourceTarget {
    let pid: pid_t
    let application: AXUIElement
    let window: AXUIElement
    let field: AXUIElement
    let value: String
    let range: CFRange
    let wholeField: Bool
    let address: Bool
    let multiline: Bool
}

// These handles are valid only in this helper process and for the original field.
private var targets: [Int: SourceTarget] = [:]

private func attribute(_ element: AXUIElement, _ name: String) -> (AXError, CFTypeRef?) {
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return (error, value)
}

private func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name).1, CFGetTypeID(value) == AXUIElementGetTypeID() else {
        return nil
    }
    return (value as! AXUIElement)
}

private func axValue(_ element: AXUIElement, _ name: String, _ type: AXValueType) -> AXValue? {
    guard let value = attribute(element, name).1, CFGetTypeID(value) == AXValueGetTypeID() else {
        return nil
    }
    let typedValue = value as! AXValue
    return AXValueGetType(typedValue) == type ? typedValue : nil
}

private func selectionRange(_ field: AXUIElement) -> CFRange? {
    var range = CFRange()
    guard let value = axValue(field, kAXSelectedTextRangeAttribute, .cfRange),
          AXValueGetValue(value, .cfRange, &range) else { return nil }
    return range
}

private func setSelection(_ field: AXUIElement, _ range: CFRange) -> AXError {
    var range = range
    guard let value = AXValueCreate(.cfRange, &range) else { return .illegalArgument }
    return AXUIElementSetAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, value)
}

private func geometry(_ window: AXUIElement) -> [Int] {
    var point = CGPoint.zero
    var size = CGSize.zero
    guard let position = axValue(window, kAXPositionAttribute, .cgPoint),
          let dimensions = axValue(window, kAXSizeAttribute, .cgSize),
          AXValueGetValue(position, .cgPoint, &point),
          AXValueGetValue(dimensions, .cgSize, &size) else { return [] }
    let coordinates = [point.x, point.y, size.width, size.height]
    let integers = coordinates.compactMap { Int(exactly: $0.rounded()) }
    return integers.count == 4 ? integers : []
}

private func wait(until deadline: DispatchTime, _ check: () -> Bool) -> Bool {
    repeat {
        if check() { return true }
        if DispatchTime.now() >= deadline { return false }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.012))
    } while DispatchTime.now() < deadline
    return false
}

private let messagingTimeout: Float = 0.075

private func sameText(_ lhs: String, _ rhs: String) -> Bool {
    lhs.utf16.elementsEqual(rhs.utf16)
}

private func browserSelectionMatches(_ selection: String, _ value: String) -> Bool {
    if sameText(selection, value) { return true }
    // Chromium can omit paragraph separators in AXSelectedText.
    return selection.utf16.lazy.filter { $0 != 10 && $0 != 13 }
        .elementsEqual(value.utf16.lazy.filter { $0 != 10 && $0 != 13 })
}

private func addressField(_ field: AXUIElement) -> Bool {
    var parent = elementAttribute(field, kAXParentAttribute)
    for _ in 0..<6 {
        guard let element = parent else { return false }
        if attribute(element, kAXRoleAttribute).1 as? String == kAXToolbarRole {
            return [kAXTitleAttribute, kAXDescriptionAttribute].contains {
                attribute(element, $0).1 as? String == "Address"
            }
        }
        parent = elementAttribute(element, kAXParentAttribute)
    }
    return false
}

private func captureBrowserField(_ field: AXUIElement, pid: pid_t, application: AXUIElement,
                                 window: AXUIElement, original: String?) -> (String, SourceTarget)? {
    let (subroleError, subrole) = attribute(field, kAXSubroleAttribute)
    let textRoles = [kAXTextFieldRole, kAXTextAreaRole, "AXSearchField", kAXComboBoxRole]
    guard let role = attribute(field, kAXRoleAttribute).1 as? String,
          textRoles.contains(role),
          [.success, .attributeUnsupported, .noValue].contains(subroleError),
          subrole as? String != kAXSecureTextFieldSubrole,
          let value = attribute(field, kAXValueAttribute).1 as? String else { return nil }

    let selected = attribute(field, kAXSelectedTextAttribute).1 as? String
    let length = value.utf16.count
    let multiline = role == kAXTextAreaRole
    let empty = value.isEmpty || (multiline && value == "\n" && (selected ?? "").isEmpty)
    let current = selectionRange(field)
    let range: CFRange
    let text: String
    let wholeField: Bool
    if let original, !original.isEmpty,
       sameText(original, value) || sameText(original + "\n", value) {
        // The older helper already checked this field before its selection
        // failure. Its attempted select-all may have left a stale AX range.
        range = CFRange(location: 0, length: length)
        text = value
        wholeField = true
    } else if empty {
        let caret = current?.location ?? 0
        range = CFRange(location: min(max(0, caret), length), length: 0)
        text = ""
        wholeField = false
    } else if let current, current.length > 0 {
        guard current.location >= 0, current.location <= length,
              current.length <= length - current.location else { return nil }
        let excerpt = (value as NSString).substring(with: NSRange(location: current.location,
                                                                  length: current.length))
        if let selected, !selected.isEmpty, !browserSelectionMatches(selected, excerpt) {
            guard current.location == 0, browserSelectionMatches(selected, value) else { return nil }
            range = CFRange(location: 0, length: length)
            text = value
            wholeField = true
        } else {
            range = current
            text = excerpt
            wholeField = current.location == 0 && current.length == length
        }
    } else {
        guard (selected ?? "").isEmpty || browserSelectionMatches(selected ?? "", value),
              current != nil || selected != nil else { return nil }
        range = CFRange(location: 0, length: length)
        text = value
        wholeField = true
    }
    return (text, SourceTarget(pid: pid, application: application, window: window, field: field,
                               value: value, range: range, wholeField: wholeField,
                               address: role == kAXTextFieldRole && addressField(field),
                               multiline: multiline))
}

private func capture(_ id: Int, original: String?) -> Reply {
    let fallback = Reply(id: id, status: .fallback)
    let workspace = NSWorkspace.shared
    guard let app = workspace.frontmostApplication,
          let name = app.localizedName, !name.isEmpty else { return fallback }
    let bundle = app.bundleIdentifier
    let isVivaldi = bundle == "com.vivaldi.Vivaldi" || bundle?.hasPrefix("com.vivaldi.Vivaldi.app.") == true
    let unavailable = Reply(id: id, status: isVivaldi ? .captureUnavailable : .fallback)
    guard AXIsProcessTrusted() else { return unavailable }
    let pid = app.processIdentifier
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, messagingTimeout)
    var result = unavailable

    _ = wait(until: .now() + .milliseconds(isVivaldi ? 600 : 200)) {
        guard workspace.frontmostApplication?.processIdentifier == pid else { return true }
        guard let window = elementAttribute(application, kAXFocusedWindowAttribute)
                ?? elementAttribute(application, kAXMainWindowAttribute),
              let field = elementAttribute(application, kAXFocusedUIElementAttribute) else { return false }
        AXUIElementSetMessagingTimeout(window, messagingTimeout)
        AXUIElementSetMessagingTimeout(field, messagingTimeout)

        let text: String
        var target: SourceTarget?
        if isVivaldi {
            guard let captured = captureBrowserField(field, pid: pid, application: application,
                                                      window: window, original: original) else { return false }
            (text, target) = captured
        } else {
            let (roleError, role) = attribute(field, kAXRoleAttribute)
            let (subroleError, subrole) = attribute(field, kAXSubroleAttribute)
            guard roleError == .success,
                  [.success, .attributeUnsupported, .noValue].contains(subroleError) else { return false }
            if role as? String == kAXSecureTextFieldSubrole || subrole as? String == kAXSecureTextFieldSubrole {
                text = ""
            } else {
                guard let selected = attribute(field, kAXSelectedTextAttribute).1 as? String else { return false }
                text = selected
            }
        }
        let title = attribute(window, kAXTitleAttribute).1 as? String ?? ""
        let bounds = geometry(window)
        guard workspace.frontmostApplication?.processIdentifier == pid,
              let current = elementAttribute(application, kAXFocusedUIElementAttribute),
              CFEqual(field, current) else { return false }
        if let target {
            if targets.count >= 32, let oldest = targets.keys.min() { targets.removeValue(forKey: oldest) }
            targets[id] = target
        }
        result = Reply(id: id, status: .ok, name: name,
                       appID: bundle.map { "bundle:\($0)" } ?? "pid:\(pid)",
                       title: title, geometry: bounds, text: text,
                       target: target == nil ? nil : id, address: target?.address,
                       wholeField: target?.wholeField)
        return true
    }
    return result
}

private func sendKey(_ key: Int, flags: CGEventFlags = .maskCommand, to pid: pid_t) -> Bool {
    guard CGPreflightPostEventAccess(),
          let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: false) else { return false }
    down.flags = flags
    up.flags = flags
    down.postToPid(pid)
    up.postToPid(pid)
    return true
}

private func restore(_ request: Request, target id: Int) -> Reply.Status {
    guard let source = targets[id] else { return .targetExpired }
    let workspace = NSWorkspace.shared
    let expiresAt = request.expiresAt ?? Date().timeIntervalSince1970 + 2
    func expired() -> Bool { Date().timeIntervalSince1970 >= expiresAt }
    func sourceWindowFocused() -> Bool {
        guard workspace.frontmostApplication?.processIdentifier == source.pid,
              let window = elementAttribute(source.application, kAXFocusedWindowAttribute)
                ?? elementAttribute(source.application, kAXMainWindowAttribute) else { return false }
        return CFEqual(window, source.window)
    }
    func fieldFocused() -> Bool {
        guard let field = elementAttribute(source.application, kAXFocusedUIElementAttribute) else { return false }
        return CFEqual(field, source.field)
    }

    var raised = false
    var requestedFocus = false
    // A tiling manager can focus a workspace while macOS still sends keys
    // to Emacs on the other display. Activate the captured process as well.
    if !expired(), workspace.frontmostApplication?.processIdentifier != source.pid {
        _ = AXUIElementSetAttributeValue(source.application, kAXFrontmostAttribute as CFString,
                                         kCFBooleanTrue)
    }
    _ = wait(until: .now() + .milliseconds(900)) {
        if expired() { return true }
        guard workspace.frontmostApplication?.processIdentifier == source.pid else { return false }
        if sourceWindowFocused() {
            if fieldFocused() { return true }
            if !requestedFocus && !expired() {
                if source.address {
                    requestedFocus = sendKey(kVK_ANSI_L, to: source.pid)
                } else if let window = elementAttribute(source.field, kAXWindowAttribute),
                          CFEqual(window, source.window) {
                    requestedFocus = AXUIElementSetAttributeValue(source.field, kAXFocusedAttribute as CFString,
                                                                   kCFBooleanTrue) == .success
                }
            }
        } else if !raised && !expired() {
            raised = AXUIElementPerformAction(source.window, kAXRaiseAction as CFString) == .success
        }
        return false
    }

    guard !expired() else { return .expired }
    if request.text == nil {
        targets.removeValue(forKey: id)
        guard sourceWindowFocused() else { return .windowUnavailable }
        return fieldFocused() ? .restored : .fieldUnavailable
    }
    guard sourceWindowFocused() else {
        return workspace.frontmostApplication?.bundleIdentifier == "org.gnu.Emacs" ? .emacsFocused : .windowUnavailable
    }
    guard fieldFocused(), let text = request.text else { return .fieldUnavailable }
    if source.address && text.contains(where: \.isNewline) { return .multilineAddress }

    let original = source.value as NSString
    let range = source.range
    let expected: String
    if source.wholeField || (source.multiline && source.value == "\n" && range.length == 0) {
        expected = text
    } else {
        guard range.location >= 0, range.location <= original.length,
              range.length >= 0, range.length <= original.length - range.location else {
            return .selectionUnavailable
        }
        expected = original.replacingCharacters(in: NSRange(location: range.location, length: range.length),
                                                with: text)
    }

    func matchesResult(_ value: String) -> Bool {
        if sameText(value, expected) { return true }
        if source.multiline {
            let normalized = value.replacingOccurrences(of: "\r\n", with: "\n")
            return sameText(normalized, expected) || sameText(normalized, expected + "\n")
        }
        // The address bar can append a selected autocomplete suffix.
        if source.address, value.utf16.starts(with: expected.utf16),
           let selected = selectionRange(source.field) {
            return selected.location == expected.utf16.count
                && selected.length == value.utf16.count - selected.location
        }
        return false
    }
    if let current = attribute(source.field, kAXValueAttribute).1 as? String,
       !sameText(current, source.value), matchesResult(current) {
        targets.removeValue(forKey: id)
        return .pasted
    }
    let originalIsCurrent = wait(until: .now() + .milliseconds(300)) {
        guard sourceWindowFocused(), fieldFocused(),
              let current = attribute(source.field, kAXValueAttribute).1 as? String else { return false }
        return sameText(current, source.value)
    }
    guard originalIsCurrent else { return .sourceChanged }

    if source.address {
        guard !expired(), sourceWindowFocused(), fieldFocused() else { return .fieldUnavailable }
        // The omnibox is a native accessibility text field, including when
        // its suggestions popup owns keyboard events. Set its complete value
        // so Command+A and Command+V cannot be routed to a different view.
        let result = AXUIElementSetAttributeValue(source.field, kAXValueAttribute as CFString,
                                                  expected as CFString)
        if result == .success || result == .cannotComplete {
            let confirmed = wait(until: .now() + .milliseconds(500)) {
                guard sourceWindowFocused(), fieldFocused(),
                      let value = attribute(source.field, kAXValueAttribute).1 as? String else { return false }
                return matchesResult(value)
            }
            if confirmed {
                let caret = CFRange(location: range.location + text.utf16.count, length: 0)
                _ = setSelection(source.field, caret)
                targets.removeValue(forKey: id)
                return .pasted
            }
        }
        // Fall back to keyboard editing only while the original text is intact.
        guard let value = attribute(source.field, kAXValueAttribute).1 as? String,
              sameText(value, source.value) else { return .pasteUnconfirmed }
    }

    func partialSelectionMatches() -> Bool {
        let selection = selectionRange(source.field)
        if selection == nil && range.length == 0
            && (source.value.isEmpty || (source.multiline && source.value == "\n")) {
            let selected = attribute(source.field, kAXSelectedTextAttribute).1 as? String
            return (selected ?? "").isEmpty
        }
        return selection?.location == range.location && selection?.length == range.length
    }
    if !source.wholeField && !partialSelectionMatches() {
        guard !expired(), sourceWindowFocused(), fieldFocused() else { return .selectionUnavailable }
        guard setSelection(source.field, range) == .success,
              wait(until: .now() + .milliseconds(300), partialSelectionMatches) else { return .selectionUnavailable }
    }
    guard !expired(), sourceWindowFocused(), fieldFocused(),
          let current = attribute(source.field, kAXValueAttribute).1 as? String,
          sameText(current, source.value) else { return .sourceChanged }

    if !text.isEmpty {
        let clipboard = NSPasteboard.general
        clipboard.clearContents()
        guard clipboard.setString(text, forType: .string) else { return .pasteUnavailable }
    }
    if !sameText(expected, source.value) {
        let key = text.isEmpty ? kVK_Delete : kVK_ANSI_V
        guard !expired(), sourceWindowFocused(), fieldFocused(),
              source.wholeField || partialSelectionMatches() else { return .selectionUnavailable }
        // Deliver the two editing commands in order. A Chromium rich editor can
        // select all correctly even when its AX range omits paragraph boundaries.
        if source.wholeField && !sendKey(kVK_ANSI_A, to: source.pid) { return .selectionUnavailable }
        guard sourceWindowFocused(), fieldFocused(),
              sendKey(key, flags: text.isEmpty ? [] : .maskCommand, to: source.pid) else { return .pasteUnavailable }
    }
    guard wait(until: .now() + .milliseconds(650), {
        guard sourceWindowFocused(), fieldFocused(),
              let value = attribute(source.field, kAXValueAttribute).1 as? String else { return false }
        return matchesResult(value)
    }) else { return .pasteUnconfirmed }
    targets.removeValue(forKey: id)
    return .pasted
}


private let decoder = JSONDecoder()
private let encoder = JSONEncoder()

// Keep the main run loop available to AppKit while waiting for the next request.
DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine() {
        guard let request = try? decoder.decode(Request.self, from: Data(line.utf8)) else { continue }
        let reply = DispatchQueue.main.sync {
            if let target = request.target {
                return Reply(id: request.id, status: restore(request, target: target))
            }
            return capture(request.id, original: request.original)
        }
        guard var output = try? encoder.encode(reply) else { continue }
        output.append(0x0a)
        FileHandle.standardOutput.write(output)
    }
    exit(0)
}
RunLoop.current.add(Port(), forMode: .default)
RunLoop.current.run()
