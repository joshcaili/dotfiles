// Inspect only the isolated test process; never enumerate titles or user content.
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 2,
      let pid = Int32(CommandLine.arguments[1]), pid > 0,
      let windows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]] else {
    fputs("Could not enumerate Quartz windows for the isolated Emacs process\n", stderr)
    exit(1)
}
let owned = windows.filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid }
print(owned.count)
