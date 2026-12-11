// The macOS adapter's helper, compiled once by macos.mjs. Each command prints JSON.
//   info PID...      start time and whether it is stopped, or null when gone or not ours
//   rusage PID...    instructions, cycles and energy so far, from proc_pid_rusage, with the
//                    process's start time so a reused pid is not taken for it
//   windows PID      the process's on-screen windows, largest first, in points, each with
//                    whether its app is frontmost and the other apps' normal windows above it
//   locked           whether the session reports the screen locked or asleep
//   display          the main display's mode: pixels, points and refresh rate

import AppKit
import CoreGraphics
import Darwin
import Foundation

func json(_ value: Any) {
  print(String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!)
}

// A process is known by its pid and its start time, so a reused pid is another process.
func bsd(_ pid: Int32) -> proc_bsdinfo? {
  var info = proc_bsdinfo()
  let n = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
  return n == MemoryLayout<proc_bsdinfo>.size ? info : nil
}
func start(_ info: proc_bsdinfo) -> String { "\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)" }

let args = Array(CommandLine.arguments.dropFirst())
let pids = args.dropFirst().compactMap { Int32($0) }

switch args.first {
case "info":
  var out: [String: Any] = [:]
  for pid in pids {
    if let info = bsd(pid) {
      out[String(pid)] = ["start": start(info), "stopped": info.pbi_status == UInt32(SSTOP)] as [String: Any]
    } else { out[String(pid)] = NSNull() }
  }
  json(out)
case "rusage":
  var out: [String: Any] = [:]
  for pid in pids {
    var info = rusage_info_v6()
    let r = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V6, $0) }
    }
    // The start is read after the counters: a pid reused between the two reads shows as a
    // start that does not match the other end's.
    if r == 0, let b = bsd(pid) {
      out[String(pid)] = ["instructions": info.ri_instructions, "cycles": info.ri_cycles, "energyNj": info.ri_energy_nj, "start": start(b)] as [String: Any]
    } else { out[String(pid)] = NSNull() }
  }
  json(out)
case "windows":
  let pid = Int(pids.first ?? 0)
  // Front to back, so the windows before one in the list are above it.
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  let front = Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1) == pid
  func rect(_ w: [String: Any]) -> CGRect {
    let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
    return CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
  }
  var out: [[String: Any]] = []
  for (i, w) in list.enumerated() where (w[kCGWindowOwnerPID as String] as? Int) == pid && (w[kCGWindowLayer as String] as? Int) == 0 {
    let r = rect(w)
    var covered: [[String: Any]] = []
    // Only normal windows (layer 0): the Dock's and Notification Center's span the screen
    // whether or not they draw there.
    for above in list[..<i] where (above[kCGWindowOwnerPID as String] as? Int) != pid && (above[kCGWindowLayer as String] as? Int) == 0
      && (above[kCGWindowAlpha as String] as? Double ?? 1) > 0 {
      let x = r.intersection(rect(above))
      if x.isNull || x.width * x.height <= 0 { continue }
      covered.append(["owner": above[kCGWindowOwnerName as String] as? String ?? "?", "x": Double(x.minX), "y": Double(x.minY), "w": Double(x.width), "h": Double(x.height)])
    }
    out.append(["id": w[kCGWindowNumber as String]!, "x": Double(r.minX), "y": Double(r.minY), "w": Double(r.width), "h": Double(r.height),
                "alpha": w[kCGWindowAlpha as String] as? Double ?? 1, "foreground": front, "covered": covered])
  }
  json(out.sorted { ($0["w"] as! Double) * ($0["h"] as! Double) > ($1["w"] as! Double) * ($1["h"] as! Double) })
case "display":
  let id = CGMainDisplayID()
  guard let mode = CGDisplayCopyDisplayMode(id) else { json(NSNull()); break }
  json(["widthPx": mode.pixelWidth, "heightPx": mode.pixelHeight, "widthPt": mode.width, "heightPt": mode.height, "refreshHz": mode.refreshRate])
case "locked":
  print((CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Int ?? 0)
default:
  FileHandle.standardError.write("usage: info|rusage PID... | windows PID | locked | display\n".data(using: .utf8)!)
  exit(2)
}
