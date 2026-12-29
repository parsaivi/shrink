import Foundation

struct ShrinkError: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

// MARK: - Running ffmpeg

final class RunningJob: @unchecked Sendable {
    private static let lock = NSLock()
    private static var live: [ObjectIdentifier: RunningJob] = [:]
    let process = Process()
    private(set) var cancelled = false

    func start() throws {
        Self.lock.lock(); defer { Self.lock.unlock() }
        if cancelled { throw CancellationError() }
        try process.run()
        Self.live[ObjectIdentifier(self)] = self
    }
    func finish() { Self.lock.lock(); Self.live[ObjectIdentifier(self)] = nil; Self.lock.unlock() }
    func cancel() {
        Self.lock.lock(); defer { Self.lock.unlock() }
        cancelled = true
        if process.isRunning { process.terminate() }
    }
    static func cancelAll() {
        lock.lock(); let jobs = Array(live.values); lock.unlock()
        jobs.forEach { $0.cancel() }
    }
}

enum Tool {
    static func path(_ name: String) -> String? {
        // The copy inside the app first, then one the person installed.
        [Bundle.main.bundlePath + "/Contents/Helpers", "/opt/homebrew/bin", "/usr/local/bin", "/opt/homebrew/opt/ffmpeg-full/bin", "/usr/bin"]
            .map { "\($0)/\(name)" }
            .first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    @discardableResult
    static func run(_ name: String, _ args: [String], onLine: ((String) -> Void)? = nil) async throws -> Data {
        guard let path = path(name) else {
            throw ShrinkError("Shrink needs ffmpeg. Install it in Terminal with: brew install ffmpeg")
        }
        let job = RunningJob()
        job.process.executableURL = URL(fileURLWithPath: path)
        job.process.arguments = args
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { cont in
                DispatchQueue.global(qos: .userInitiated).async {
                    cont.resume(with: Result { try wait(job, onLine: onLine) })
                }
            }
        } onCancel: { job.cancel() }
    }

    private static func wait(_ job: RunningJob, onLine: ((String) -> Void)?) throws -> Data {
        let out = Pipe(), err = Pipe()
        job.process.standardOutput = out
        job.process.standardError = err
        job.process.standardInput = FileHandle.nullDevice
        try job.start()
        defer { job.finish() }

        var errData = Data()
        let group = DispatchGroup()
        group.enter()
        DispatchQueue.global().async {
            errData = err.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }
        var data = Data()
        if let onLine {
            var rest = Data()
            while case let chunk = out.fileHandleForReading.availableData, !chunk.isEmpty {
                rest.append(chunk)
                while let nl = rest.firstIndex(of: 10) {
                    onLine(String(decoding: rest[rest.startIndex..<nl], as: UTF8.self))
                    rest = Data(rest[rest.index(after: nl)...])
                }
            }
        } else {
            data = out.fileHandleForReading.readDataToEndOfFile()
        }
        job.process.waitUntilExit()
        group.wait()
        if job.cancelled { throw CancellationError() }
        guard job.process.terminationStatus == 0 else {
            let lines = String(decoding: errData, as: UTF8.self).split(separator: "\n").suffix(4)
            throw ShrinkError("ffmpeg could not finish.\n" + lines.joined(separator: "\n"))
        }
        return data
    }
}

// MARK: - What is in a file

struct VideoInfo: Equatable {
    var url: URL
    var duration: Double
    var width: Int, height: Int
    var fps: Double
    var bytes: Int64
    var videoStream: Int
    var videoCodec: String
    var audioCodec: String?
    var isHDR: Bool

    var fitsInMP4: Bool {
        ["h264", "hevc"].contains(videoCodec) && [nil, "aac", "mp3", "ac3", "eac3", "alac"].contains(audioCodec)
    }

    static func read(_ url: URL) async throws -> VideoInfo {
        let name = url.lastPathComponent
        let data: Data
        do {
            data = try await Tool.run("ffprobe", ["-v", "error", "-of", "json", "-show_format", "-show_streams", url.path])
        } catch is CancellationError { throw CancellationError()
        } catch let e as ShrinkError where e.text.contains("brew") { throw e
        } catch { throw ShrinkError("“\(name)” can’t be opened. It may be damaged, or still recording.") }

        let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        let streams = json["streams"] as? [[String: Any]] ?? []
        let format = json["format"] as? [String: Any] ?? [:]
        func isCover(_ s: [String: Any]) -> Bool { (s["disposition"] as? [String: Any])?["attached_pic"] as? Int == 1 }
        guard let v = streams.first(where: { $0["codec_type"] as? String == "video" && !isCover($0) }),
              var w = v["width"] as? Int, var h = v["height"] as? Int else {
            throw ShrinkError("“\(name)” has no video in it.")
        }
        guard let duration = Double(format["duration"] as? String ?? v["duration"] as? String ?? ""), duration > 0.1 else {
            throw ShrinkError("“\(name)” has no length. If it is still recording, stop the recording first.")
        }
        let rotation = (v["side_data_list"] as? [[String: Any]])?.compactMap { $0["rotation"] as? Int }.first ?? 0
        if abs(rotation) % 180 == 90 { swap(&w, &h) }
        let rate = (v["avg_frame_rate"] as? String ?? "30/1").split(separator: "/").compactMap { Double($0) }
        let fps = rate.count == 2 && rate[1] > 0 && rate[0] > 0 ? rate[0] / rate[1] : 30
        let size = Int64(format["size"] as? String ?? "") ?? 0
        return VideoInfo(
            url: url, duration: duration, width: w, height: h, fps: fps, bytes: size,
            videoStream: v["index"] as? Int ?? 0, videoCodec: v["codec_name"] as? String ?? "",
            audioCodec: streams.first { $0["codec_type"] as? String == "audio" }?["codec_name"] as? String,
            isHDR: ["smpte2084", "arib-std-b67"].contains(v["color_transfer"] as? String ?? ""))
    }
}

struct Piece: Equatable {
    var info: VideoInfo
    var start: Double
    var end: Double
    var length: Double { max(0, end - start) }
    var isWhole: Bool { start < 0.05 && end > info.duration - 0.05 }
    /// Share of the file that this piece takes up now.
    var bytes: Double { Double(info.bytes) * length / info.duration }
}

// MARK: - Making the smaller file

enum Look: Equatable { case same, softer, blurry, unknown, impossible(minimumMB: Int) }
struct Outlook: Equatable { var shortSide: Int; var look: Look }

struct Recipe {
    var pieces: [Piece]
    var limitMB: Double?      // nil: join or cut only, don't shrink
    var speed: Double = 1

    var length: Double { pieces.reduce(0) { $0 + $1.length } / speed }
    var currentBytes: Double { pieces.reduce(0) { $0 + $1.bytes } }
    var fps: Double { min(30, pieces.map(\.info.fps).max() ?? 30) }

    /// Nothing to encode: the video only needs an MP4 wrapper.
    var canCopy: Bool {
        guard pieces.count == 1, let p = pieces.first, p.isWhole, speed == 1, p.info.fitsInMP4 else { return false }
        guard let limitMB else { return true }
        return Double(p.info.bytes) < limitMB * 1e6 * 0.985
    }

    func canvas(shortSide: Int = 1080) -> (w: Int, h: Int) {
        guard let f = pieces.first?.info else { return (1280, 720) }
        let k = min(1, Double(shortSide) / Double(min(f.width, f.height)))
        func even(_ x: Int) -> Int { max(2, Int((Double(x) * k / 2).rounded()) * 2) }
        return (even(f.width), even(f.height))
    }

    /// Bits per second for picture and sound that land just under the limit.
    func rates() -> (video: Double, audio: Double)? {
        guard let limitMB, length > 0 else { return nil }
        let total = limitMB * 1e6 * 8 * 0.955 / length
        let audio: Double = pieces.allSatisfy { $0.info.audioCodec == nil } ? 0
            : total < 350_000 ? min(56_000, total * 0.3) : total < 900_000 ? 96_000 : 128_000
        return (min(total - audio, max(60_000, currentBytes * 8 / length)), audio)   // never bigger than it is now
    }

    private func picture(_ p: Piece, _ size: (w: Int, h: Int)) -> String {
        let hdr = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,"
        return (p.info.isHDR ? hdr : "")
            + "scale=\(size.w):\(size.h):force_original_aspect_ratio=decrease:flags=lanczos,"
            + "pad=\(size.w):\(size.h):(ow-iw)/2:(oh-ih)/2,setsar=1,fps=\(fps),format=yuv420p"
    }

    func inputs() -> [String] {
        pieces.flatMap { ["-ss", String(format: "%.3f", $0.start), "-t", String(format: "%.3f", $0.length), "-i", $0.info.url.path] }
    }

    func graph(shortSide: Int, sound: Bool) -> String {
        let size = canvas(shortSide: shortSide)
        var parts: [String] = [], joins = ""
        for (i, p) in pieces.enumerated() {
            parts.append("[\(i):\(p.info.videoStream)]\(picture(p, size))[v\(i)]")
            joins += "[v\(i)]"
            guard sound else { continue }
            parts.append((p.info.audioCodec == nil ? "anullsrc=r=48000:cl=stereo,atrim=duration=\(p.length)" : "[\(i):a:0]aresample=48000:async=1")
                         + ",aformat=sample_fmts=fltp:channel_layouts=stereo[a\(i)]")
            joins += "[a\(i)]"
        }
        parts.append("\(joins)concat=n=\(pieces.count):v=1:a=\(sound ? 1 : 0)[jv]" + (sound ? "[ja]" : ""))
        parts.append("[jv]setpts=PTS/\(speed),fps=\(fps)[v]")
        if sound { parts.append("[ja]atempo=\(speed)[a]") }
        return parts.joined(separator: ";")
    }

    // MARK: Trying it on a sample

    /// Three 8 second parts of the finished video, or all of it when it is short.
    private var sample: Recipe {
        let total = pieces.reduce(0) { $0 + $1.length }
        guard total > 26 else { return Recipe(pieces: pieces) }
        var parts: [Piece] = []
        for spot in [0.1, 0.5, 0.85] {
            var t = spot * (total - 8)
            for p in pieces {
                if t < p.length {
                    parts.append(Piece(info: p.info, start: p.start + t, end: min(p.end, p.start + t + 8)))
                    break
                }
                t -= p.length
            }
        }
        return Recipe(pieces: parts.filter { $0.length > 0.5 })
    }

    /// Encodes the sample at the chosen size in a few resolutions, scores each against the original, and keeps the best.
    func outlook() async throws -> Outlook {
        let base = canvas(), side = min(base.w, base.h)
        guard let rate = rates()?.video else { return Outlook(shortSide: side, look: .same) }
        guard rate >= 28_000 else {
            return Outlook(shortSide: side, look: .impossible(minimumMB: max(1, Int((60_000 * length / 8e6).rounded(.up)))))
        }
        let dir = try Self.tempFolder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let sample = sample, original = dir.appendingPathComponent("original.mp4").path
        try await Tool.run("ffmpeg", ["-v", "error", "-y"] + sample.inputs() + ["-filter_complex", sample.graph(shortSide: 1080, sound: false),
            "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", original])

        let scores = try await withThrowingTaskGroup(of: (Int, Double)?.self) { group in
            for s in Set([side, 720, 480].filter { $0 <= side }) {
                let size = canvas(shortSide: s), name = dir.appendingPathComponent("\(s)").path
                group.addTask {
                    let x264 = ["-v", "error", "-y", "-i", original, "-vf", "scale=\(size.w):\(size.h):flags=lanczos",
                                "-c:v", "libx264", "-preset", "medium", "-b:v", "\(Int(rate))", "-passlogfile", name]
                    try await Tool.run("ffmpeg", x264 + ["-pass", "1", "-f", "null", "-"])
                    try await Tool.run("ffmpeg", x264 + ["-pass", "2", name + ".mp4"])
                    do {
                        try await Tool.run("ffmpeg", ["-v", "error", "-i", name + ".mp4", "-i", original, "-filter_complex",
                            "[0]scale=\(base.w):\(base.h):flags=bicubic[a];[a][1]libvmaf=n_threads=4:n_subsample=5:log_fmt=json:log_path=\(name).json", "-f", "null", "-"])
                    } catch is CancellationError { throw CancellationError() } catch { return nil }
                    let json = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: name + ".json"))) as? [String: Any]
                    let mean = ((json?["pooled_metrics"] as? [String: Any])?["vmaf"] as? [String: Any])?["mean"] as? Double
                    return mean.map { (s, $0) }
                }
            }
            return try await group.reduce(into: [(Int, Double)]()) { if let r = $1 { $0.append(r) } }
        }
        if ProcessInfo.processInfo.environment["SHRINK_LOG"] != nil { print("scores", scores.sorted { $0.0 > $1.0 }) }
        guard let best = scores.max(by: { $0.1 < $1.1 }) else { return Outlook(shortSide: side, look: .unknown) }
        return Outlook(shortSide: best.0, look: best.1 >= 80 ? .same : best.1 >= 55 ? .softer : .blurry)
    }

    // MARK: Saving

    func save(to out: URL, outlook known: Outlook?, progress: @escaping (Double) -> Void) async throws {
        let dir = try Self.tempFolder(near: out)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("out.mp4").path

        if canCopy, let p = pieces.first {
            try await encode(["-i", p.info.url.path, "-map", "0:\(p.info.videoStream)", "-map", "0:a?", "-c", "copy"]
                + (p.info.videoCodec == "hevc" ? ["-tag:v", "hvc1"] : []) + ["-movflags", "+faststart", file]) { progress($0) }
        } else if limitMB == nil {
            try await encode(inputs() + ["-filter_complex", graph(shortSide: 4320, sound: true), "-map", "[v]", "-map", "[a]",
                "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", file]) { progress($0) }
        } else {
            let look: Outlook
            if let known { look = known } else { look = try await outlook() }
            if case .impossible(let mb) = look.look { throw ShrinkError("That is too small for a video this long. Try \(mb) MB or more.") }
            var rate = rates()!
            let sound = rate.audio > 0
            let log = dir.appendingPathComponent("pass").path
            for attempt in 0..<3 {
                let video = ["-c:v", "libx264", "-preset", "slow", "-b:v", "\(Int(rate.video))", "-passlogfile", log]
                if attempt == 0 {
                    try await encode(inputs() + ["-filter_complex", graph(shortSide: look.shortSide, sound: false), "-map", "[v]"]
                        + video + ["-pass", "1", "-f", "null", "-"]) { progress($0 * 0.35) }
                }
                try await encode(inputs() + ["-filter_complex", graph(shortSide: look.shortSide, sound: sound), "-map", "[v]"]
                    + (sound ? ["-map", "[a]", "-c:a", "aac", "-b:a", "\(Int(rate.audio))", "-ac", rate.audio < 90_000 ? "1" : "2"] : [])
                    + video + ["-pass", "2", "-movflags", "+faststart", file]) { progress(0.35 + $0 * 0.65) }
                let size = Double(try FileManager.default.attributesOfItem(atPath: file)[.size] as? Int64 ?? 0)
                if size <= limitMB! * 1e6 { break }
                if attempt == 2 { throw ShrinkError("Could not get this video under \(Int(limitMB!)) MB. Try a bigger size.") }
                rate.video *= limitMB! * 1e6 * 0.94 / size
            }
        }

        let made = try await VideoInfo.read(URL(fileURLWithPath: file))
        guard abs(made.duration - length) < max(1, length * 0.01) else {
            throw ShrinkError("The new video came out the wrong length, so it was not saved. Your original is unchanged.")
        }
        try FileManager.default.moveItem(atPath: file, toPath: out.path)
    }

    private func encode(_ args: [String], progress: @escaping (Double) -> Void) async throws {
        let total = length
        try await Tool.run("ffmpeg", ["-v", "error", "-y", "-progress", "pipe:1", "-nostats"] + args) { line in
            guard line.hasPrefix("out_time_us="), let us = Double(line.dropFirst(12)) else { return }
            progress(min(1, max(0, us / 1e6 / total)))
        }
    }

    // MARK: Files

    private static let foldersLock = NSLock()
    private static var folders: [URL] = []

    static func tempFolder(near url: URL? = nil) throws -> URL {
        var made = url.flatMap { try? FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: $0, create: true) }
        if made == nil {
            let d = FileManager.default.temporaryDirectory.appendingPathComponent("shrink-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            made = d
        }
        foldersLock.lock(); folders.append(made!); foldersLock.unlock()
        return made!
    }
    /// Quitting in the middle of a job skips the normal clean-up, so the app calls this.
    static func removeTempFolders() {
        foldersLock.lock(); defer { foldersLock.unlock() }
        folders.forEach { try? FileManager.default.removeItem(at: $0) }
    }

    /// Next to the original, or in Downloads when that folder is read-only. Never an existing name.
    func outputURL() -> URL {
        let first = pieces[0].info.url
        var folder = first.deletingLastPathComponent()
        if !FileManager.default.isWritableFile(atPath: folder.path) {
            folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        }
        let note = limitMB.map { "under \(Self.short($0)) MB" } ?? (pieces.count > 1 ? "joined" : speed > 1 ? "faster" : pieces[0].isWhole ? "" : "cut")
        let base = first.deletingPathExtension().lastPathComponent + (note.isEmpty ? "" : " (\(note))")
        var url = folder.appendingPathComponent(base + ".mp4"), n = 2
        while FileManager.default.fileExists(atPath: url.path) {
            url = folder.appendingPathComponent("\(base) \(n).mp4"); n += 1
        }
        return url
    }

    static func short(_ x: Double) -> String { x == x.rounded() ? String(Int(x)) : String(format: "%.1f", x) }
}
