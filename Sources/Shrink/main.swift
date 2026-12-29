import Foundation

// Shrink --cli 20 a.mkv@0-457 b.mkv@10-   runs without a window. "keep" instead of a number only joins or cuts.
let args = CommandLine.arguments
if args.count > 3, args[1] == "--cli" {
    let done = DispatchSemaphore(value: 0)
    Task {
        do {
            var pieces: [Piece] = []
            for a in args[3...] {
                let parts = a.split(separator: "@", maxSplits: 1).map(String.init)
                let info = try await VideoInfo.read(URL(fileURLWithPath: parts[0]))
                let range = parts.count > 1 ? parts[1].split(separator: "-", omittingEmptySubsequences: false).map(String.init) : ["", ""]
                pieces.append(Piece(info: info, start: Double(range[0]) ?? 0, end: Double(range[1]) ?? info.duration))
            }
            let env = ProcessInfo.processInfo.environment
            let r = Recipe(pieces: pieces, limitMB: Double(args[2]), speed: Double(env["SPEED"] ?? "") ?? 1)
            let t = Date()
            let look = r.canCopy || r.limitMB == nil ? nil : try await r.outlook()
            let t1 = Date()
            if let look { print(String(format: "%.0f kbps, %dp, %@, checked in %.1fs", (r.rates()?.video ?? 0) / 1000, look.shortSide, "\(look.look)", t1.timeIntervalSince(t))) }
            let out = r.outputURL()
            try await r.save(to: out, outlook: look) { _ in }
            let made = try await VideoInfo.read(out)
            print(String(format: "OK %@ | %.2f MB -> %.2f MB | %.2fs long | %dx%d %.0ffps | took %.1fs", out.lastPathComponent,
                         r.currentBytes / 1e6, Double(made.bytes) / 1e6, made.duration, made.width, made.height, made.fps, Date().timeIntervalSince(t1)))
        } catch { print("ERROR", error.localizedDescription) }
        done.signal()
    }
    done.wait()
} else {
    ShrinkApp.main()
}
