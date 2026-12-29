import AVFoundation
import SwiftUI

@MainActor
final class Model: ObservableObject {
    struct Clip: Identifiable, Equatable {
        let id = UUID()
        var piece: Piece
        var thumbs: [NSImage] = []
        var playable: URL?
    }
    struct Saved: Equatable { var url: URL; var before: Double; var after: Double; var length: Double }
    enum State: Equatable { case editing, saving(Double, String), done(Saved) }

    @Published var clips: [Clip] = []
    @Published var selected: Clip.ID?
    @Published var state: State = .editing
    @Published var opening = false
    @Published var error: String?
    @Published var outlook: Outlook?
    @Published var playhead = 0.0
    @Published var playing = false
    @Published var speedUp = false { didSet { if speedUp != oldValue { measure() } } }

    @AppStorage("limitMB") var limitMB = 20.0 { didSet { measure() } }   // 0 means "don't shrink"
    @AppStorage("customMB") var customMB = 100.0
    @AppStorage("maxMinutes") var maxMinutes = 10.0 { didSet { if speedUp { measure() } } }

    let player = AVPlayer()
    private var observer: Any?
    private var saving: Task<Void, Never>?
    private var measuring: Task<Void, Never>?
    private let scratch = try? Recipe.tempFolder()

    init() {
        observer = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 20), queue: .main) { [weak self] t in
            MainActor.assumeIsolated {
                guard let self, self.player.rate > 0, let c = self.current else { return }
                self.playhead = t.seconds
                if t.seconds >= c.piece.end { self.pause() }
            }
        }
    }

    // MARK: What will be saved

    var current: Clip? { clips.first { $0.id == selected } }
    var totalLength: Double { clips.reduce(0) { $0 + $1.piece.length } }

    /// 10:31 with a 10 minute limit gives 1.055, which ends at 9:58.
    var speed: Double {
        let limit = maxMinutes * 60
        guard speedUp, limit >= 1, totalLength > limit else { return 1 }
        return totalLength / (limit - min(2, limit * 0.01))
    }
    var recipe: Recipe {
        var r = Recipe(pieces: clips.map(\.piece), limitMB: limitMB > 0 ? limitMB : nil)
        r.speed = speed
        return r
    }

    // MARK: Opening

    func open(_ urls: [URL]) {
        if case .saving = state { return }
        if case .done = state { reset() }
        opening = true
        Task {
            defer { opening = false }
            for url in urls {
                do {
                    let info = try await VideoInfo.read(url)
                    let clip = Clip(piece: Piece(info: info, start: 0, end: info.duration))
                    clips.append(clip)
                    if clips.count == 1 { select(clip.id) }
                    prepare(clip)
                } catch { self.error = error.localizedDescription }
            }
            measure()
        }
    }

    func choose() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.movie, .video, .init(filenameExtension: "mkv"), .init(filenameExtension: "webm")].compactMap { $0 }
        panel.allowsMultipleSelection = true
        if panel.runModal() == .OK { open(panel.urls) }
    }

    func remove(_ id: Clip.ID) {
        clips.removeAll { $0.id == id }
        if selected == id { if let f = clips.first { select(f.id) } else { reset() } }
        measure()
    }

    func reset() {
        saving?.cancel(); measuring?.cancel(); pause()
        player.replaceCurrentItem(with: nil)
        clips = []; selected = nil; outlook = nil; speedUp = false; state = .editing
    }

    private func prepare(_ clip: Clip) {
        let info = clip.piece.info
        Task {
            let count = 12
            await withTaskGroup(of: (Int, NSImage?).self) { group in
                var next = 0
                func add() {
                    guard next < count else { return }
                    let i = next; next += 1
                    let t = info.duration * (Double(i) + 0.5) / Double(count)
                    group.addTask {
                        let png = try? await Tool.run("ffmpeg", ["-v", "error", "-ss", "\(t)", "-i", info.url.path, "-map", "0:\(info.videoStream)",
                                                                "-frames:v", "1", "-vf", "scale=-2:112", "-c:v", "png", "-f", "image2pipe", "-"])
                        return (i, png.flatMap(NSImage.init(data:)))
                    }
                }
                for _ in 0..<4 { add() }
                var images: [Int: NSImage] = [:]
                for await (i, image) in group { images[i] = image; add() }
                update(clip.id) { $0.thumbs = images.sorted { $0.key < $1.key }.map(\.value) }
            }
        }
        Task {
            let url = await playableCopy(info)
            update(clip.id) { $0.playable = url }
            if selected == clip.id { loadPlayer() }
        }
    }

    /// The Mac player can't open MKV or WebM, so those get a temporary MP4 to play.
    private func playableCopy(_ info: VideoInfo) async -> URL? {
        if (try? await AVURLAsset(url: info.url).load(.isPlayable)) == true { return info.url }
        guard let file = scratch?.appendingPathComponent(UUID().uuidString + ".mp4") else { return nil }
        let head = ["-v", "error", "-i", info.url.path, "-map", "0:\(info.videoStream)", "-map", "0:a:0?"]
        if info.fitsInMP4 {
            _ = try? await Tool.run("ffmpeg", head + ["-c", "copy"] + (info.videoCodec == "hevc" ? ["-tag:v", "hvc1"] : []) + [file.path])
            if (try? await AVURLAsset(url: file).load(.isPlayable)) == true { return file }
        }
        _ = try? await Tool.run("ffmpeg", ["-y"] + head + ["-vf", "scale=-2:540,format=yuv420p", "-c:v", "h264_videotoolbox", "-b:v", "2M", "-c:a", "aac", file.path])
        return (try? await AVURLAsset(url: file).load(.isPlayable)) == true ? file : nil
    }

    private func update(_ id: Clip.ID, _ change: (inout Clip) -> Void) {
        if let i = clips.firstIndex(where: { $0.id == id }) { change(&clips[i]) }
    }

    // MARK: Playing and cutting

    func select(_ id: Clip.ID) {
        guard selected != id else { return }
        pause(); selected = id
        playhead = current?.piece.start ?? 0
        loadPlayer()
    }
    private func loadPlayer() {
        player.replaceCurrentItem(with: current?.playable.map { AVPlayerItem(url: $0) })
        seek(playhead)
    }
    func seek(_ t: Double) {
        playhead = t
        player.seek(to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }
    func togglePlay() {
        guard let c = current else { return }
        if playing { pause(); return }
        if playhead < c.piece.start || playhead >= c.piece.end - 0.1 { seek(c.piece.start) }
        player.play(); playing = true
    }
    func pause() { player.pause(); playing = false }

    func cut(_ id: Clip.ID, start: Double? = nil, end: Double? = nil) {
        select(id); pause()
        update(id) {
            if let start { $0.piece.start = min(max(0, start), $0.piece.end - 0.5) }
            if let end { $0.piece.end = max(min($0.piece.info.duration, end), $0.piece.start + 0.5) }
        }
        if let c = current { seek(start != nil ? c.piece.start : c.piece.end) }
        measure()
    }

    // MARK: Measuring and saving

    /// Runs again whenever the videos, the cuts or the size change.
    func measure() {
        measuring?.cancel(); outlook = nil
        let r = recipe
        guard !clips.isEmpty, r.limitMB != nil, !r.canCopy else { return }
        measuring = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, let o = try? await r.outlook(), !Task.isCancelled else { return }
            outlook = o
        }
    }

    func save() {
        pause(); measuring?.cancel()
        let r = recipe, out = r.outputURL(), before = r.currentBytes, began = Date()
        state = .saving(0, "")
        saving = Task {
            do {
                try await r.save(to: out, outlook: outlook) { p in
                    Task { @MainActor in
                        guard case .saving(let old, _) = self.state, p > old else { return }
                        let left = Date().timeIntervalSince(began) / p * (1 - p)
                        self.state = .saving(p, p > 0.06 ? "About \(Self.words(left)) left" : "")
                    }
                }
                let size = (try? FileManager.default.attributesOfItem(atPath: out.path)[.size] as? Int64) ?? 0
                state = .done(Saved(url: out, before: before, after: Double(size), length: r.length))
            } catch is CancellationError { if case .saving = state { state = .editing }
            } catch { state = .editing; self.error = error.localizedDescription }
        }
    }
    func cancel() { saving?.cancel(); state = .editing }
    func quit() {
        RunningJob.cancelAll()
        Recipe.removeTempFolders()
    }

    // MARK: Words

    static func words(_ s: Double) -> String {
        s < 60 ? "\(max(1, Int(s / 5) * 5)) seconds" : Int((s / 60).rounded()) == 1 ? "a minute" : "\(Int((s / 60).rounded())) minutes"
    }
    static func clock(_ s: Double) -> String {
        let t = Int(s.rounded()); let h = t / 3600
        return h > 0 ? String(format: "%d:%02d:%02d", h, t % 3600 / 60, t % 60) : String(format: "%d:%02d", t / 60, t % 60)
    }
    /// "7:37", "1:02:10", "457" and "7:37.5" all work.
    static func seconds(_ text: String) -> Double? {
        let parts = text.split(separator: ":").map { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard !parts.isEmpty, parts.count <= 3, !parts.contains(nil) else { return nil }
        return parts.reduce(0) { $0 * 60 + $1! }
    }
    static func size(_ bytes: Double) -> String {
        bytes < 9.95e6 ? String(format: "%.1f MB", bytes / 1e6) : bytes < 1e9 ? "\(Int((bytes / 1e6).rounded())) MB" : String(format: "%.1f GB", bytes / 1e9)
    }
}
