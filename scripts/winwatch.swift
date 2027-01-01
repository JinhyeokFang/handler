import CoreGraphics
import Foundation

let seconds = Double(CommandLine.arguments[1])!
let start = Date()
while Date().timeIntervalSince(start) < seconds {
  let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  var rows: [String] = []
  for window in list {
    guard (window[kCGWindowOwnerName as String] as? String)?.lowercased() == "handler", (window[kCGWindowLayer as String] as? Int) == 0 else { continue }
    let bounds = window[kCGWindowBounds as String] as! [String: Any]
    rows.append("{\"pid\":\(window[kCGWindowOwnerPID as String]!),\"id\":\(window[kCGWindowNumber as String]!),\"alpha\":\(window[kCGWindowAlpha as String]!),\"x\":\(bounds["X"]!),\"y\":\(bounds["Y"]!),\"w\":\(bounds["Width"]!),\"h\":\(bounds["Height"]!)}")
  }
  print("{\"at\":\(Int(Date().timeIntervalSince1970 * 1000)),\"windows\":[\(rows.joined(separator: ","))]}")
  fflush(stdout)
  usleep(4000)
}
