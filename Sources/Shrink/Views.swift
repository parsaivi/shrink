import AVKit
import SwiftUI

/// `@State` is a macro whose plugin only ships with full Xcode. This is the same type without the macro.
typealias Local = SwiftUI.State

struct ShrinkApp: App {
    @NSApplicationDelegateAdaptor(Delegate.self) var delegate
    var body: some Scene {
        Window("Shrink", id: "main") {
            ContentView().environmentObject(delegate.model)
        }
        .defaultSize(width: 760, height: 680)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Open…") { delegate.model.choose() }.keyboardShortcut("o")
            }
        }
    }
}

@MainActor
final class Delegate: NSObject, NSApplicationDelegate {
    let model = Model()
    func application(_ app: NSApplication, open urls: [URL]) { model.open(urls) }
    #if SNAPSHOT
    // Test build only: SNAPSHOT="picture.png seconds" draws the window to a file.
    func applicationDidFinishLaunching(_ note: Notification) {
        let env = ProcessInfo.processInfo.environment
        if let files = env["OPEN"] { model.open(files.split(separator: "|").map { URL(fileURLWithPath: String($0)) }) }
        for shot in (env["SNAPSHOT"] ?? "").split(separator: "|") {
            let f = shot.split(separator: " ").map(String.init)
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(f[1])!) {
                switch f.count > 2 ? f[2] : "" {
                case "save": self.model.save()
                case "cut": self.model.cut(self.model.clips[0].id, end: 57.5); if self.model.clips.count > 1 { self.model.cut(self.model.clips[1].id, start: 10) }
                case "light": NSApp.appearance = NSAppearance(named: .aqua)
                case "play": self.model.togglePlay()
                case "log": print("player status", self.model.player.currentItem?.status.rawValue ?? -1, "playhead", self.model.playhead, "playing", self.model.playing, self.model.outlook as Any, self.model.state)
                case "speed": self.model.maxMinutes = 1.5; self.model.speedUp = true
                case "speedoff": self.model.maxMinutes = 10
                case "cancel": self.model.cancel()
                case "quit": NSApp.terminate(nil)
                default:
                    guard let v = NSApp.windows.first(where: { $0.isVisible })?.contentView, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
                    v.cacheDisplay(in: v.bounds, to: rep)
                    try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: f[0]))
                }
            }
        }
    }
    #endif
    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ note: Notification) { model.quit() }
}

struct ContentView: View {
    @EnvironmentObject var model: Model
    @Local private var hovering = false

    var body: some View {
        Group {
            if model.clips.isEmpty { EmptyScreen(hovering: hovering) } else { Editor() }
        }
        .frame(minWidth: 640, minHeight: 580)
        .overlay {
            if hovering && !model.clips.isEmpty {
                RoundedRectangle(cornerRadius: 12).strokeBorder(Color.accentColor, lineWidth: 3).padding(4)
            }
        }
        .dropDestination(for: URL.self) { urls, _ in model.open(urls); return true } isTargeted: { hovering = $0 }
        .alert("That didn’t work", isPresented: .init(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            Button("OK") { model.error = nil }
        } message: { Text(model.error ?? "") }
    }
}

struct EmptyScreen: View {
    @EnvironmentObject var model: Model
    var hovering: Bool
    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "film.stack").font(.system(size: 54, weight: .light)).foregroundStyle(hovering ? Color.accentColor : .secondary)
            Text("Drop a video here").font(.title.weight(.semibold))
            Text("Drop two or more to join them.").foregroundStyle(.secondary)
            Button("Choose a video…") { model.choose() }.controlSize(.large).buttonStyle(.borderedProminent).padding(.top, 6)
            ProgressView().controlSize(.small).opacity(model.opening ? 1 : 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(hovering ? Color.accentColor : Color.secondary.opacity(0.35), style: .init(lineWidth: 2, dash: [8, 6]))
                .padding(20)
        }
    }
}

struct Editor: View {
    @EnvironmentObject var model: Model
    var body: some View {
        VStack(spacing: 16) {
            Preview().frame(maxWidth: .infinity, maxHeight: .infinity)
            switch model.state {
            case .editing:
                ScrollView { VStack(spacing: 14) { ForEach(model.clips) { ClipRow(clip: $0) } }.padding(.horizontal, 2) }
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(height: min(CGFloat(model.clips.count) * 104 - 12, 210))
                SizeButtons()
                SpeedRow()
                BottomBar()
            case .saving(let p, let left): Saving(progress: p, left: left)
            case .done(let saved): Done(saved: saved)
            }
        }
        .padding(20)
    }
}

// MARK: - Preview

struct PlayerSurface: NSViewRepresentable {
    let player: AVPlayer
    func makeNSView(context: Context) -> AVPlayerView {
        let v = AVPlayerView(); v.player = player; v.controlsStyle = .none; return v
    }
    func updateNSView(_ v: AVPlayerView, context: Context) {}
}

struct Preview: View {
    @EnvironmentObject var model: Model
    var body: some View {
        ZStack {
            Color.black
            PlayerSurface(player: model.player)
            Button { model.togglePlay() } label: {
                ZStack {
                    Color.clear.contentShape(Rectangle())
                    if !model.playing {
                        Image(systemName: "play.fill").font(.system(size: 26)).foregroundStyle(.white)
                            .frame(width: 64, height: 64).background(.black.opacity(0.55), in: Circle())
                    }
                }
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.space, modifiers: [])
            .accessibilityLabel(model.playing ? "Pause" : "Play")
        }
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

// MARK: - One video, with its ends to drag

struct ClipRow: View {
    @EnvironmentObject var model: Model
    let clip: Model.Clip
    private let height: CGFloat = 56, grip: CGFloat = 14

    var body: some View {
        VStack(spacing: 5) {
            GeometryReader { geo in
                let w = geo.size.width - grip * 2, d = clip.piece.info.duration
                let x0 = w * clip.piece.start / d, x1 = w * clip.piece.end / d
                ZStack(alignment: .topLeading) {
                    HStack(spacing: 0) {
                        ForEach(Array(clip.thumbs.enumerated()), id: \.offset) { _, image in
                            Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
                                .frame(width: w / CGFloat(max(1, clip.thumbs.count)), height: height).clipped()
                        }
                    }
                    .frame(width: w, height: height, alignment: .leading)
                    .background(Color.secondary.opacity(0.2))
                    .overlay(alignment: .leading) { Color.black.opacity(0.6).frame(width: x0) }
                    .overlay(alignment: .trailing) { Color.black.opacity(0.6).frame(width: max(0, w - x1)) }
                    .offset(x: grip)
                    .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                        model.select(clip.id); model.pause()
                        model.seek(min(max(clip.piece.start, (g.location.x - grip) / w * d), clip.piece.end))
                    })

                    RoundedRectangle(cornerRadius: 6).strokeBorder(Color.yellow, lineWidth: 3)
                        .frame(width: x1 - x0 + grip * 2, height: height).offset(x: x0).allowsHitTesting(false)

                    if model.selected == clip.id {
                        Capsule().fill(.white).shadow(radius: 1).frame(width: 3, height: height + 6)
                            .offset(x: grip + w * min(max(model.playhead, 0), d) / d - 1.5, y: -3).allowsHitTesting(false)
                    }
                    handle("chevron.compact.left", "Start").offset(x: x0)
                        .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .named(clip.id)).onChanged { model.cut(clip.id, start: ($0.location.x - grip / 2) / w * d) })
                        .accessibilityValue(Model.clock(clip.piece.start))
                        .accessibilityAdjustableAction { model.cut(clip.id, start: clip.piece.start + ($0 == .increment ? 1 : -1)) }
                    handle("chevron.compact.right", "End").offset(x: x1 + grip)
                        .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .named(clip.id)).onChanged { model.cut(clip.id, end: ($0.location.x - grip * 1.5) / w * d) })
                        .accessibilityValue(Model.clock(clip.piece.end))
                        .accessibilityAdjustableAction { model.cut(clip.id, end: clip.piece.end + ($0 == .increment ? 1 : -1)) }
                }
                .coordinateSpace(.named(clip.id))
            }
            .frame(height: height)

            HStack(spacing: 8) {
                TimeField(label: "Start", value: clip.piece.start) { model.cut(clip.id, start: $0) }
                Spacer()
                Text(clip.piece.info.url.lastPathComponent).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
                Button { model.remove(clip.id) } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).foregroundStyle(.secondary).help("Remove this video").accessibilityLabel("Remove this video")
                Spacer()
                TimeField(label: "End", value: clip.piece.end) { model.cut(clip.id, end: $0) }
            }
            .font(.callout)
        }
    }

    private func handle(_ symbol: String, _ label: String) -> some View {
        Image(systemName: symbol).font(.system(size: 18, weight: .bold)).foregroundStyle(.black)
            .frame(width: grip, height: height).background(Color.yellow, in: RoundedRectangle(cornerRadius: 5))
            .contentShape(Rectangle().inset(by: -5)).pointerStyle(.frameResize(position: label == "Start" ? .leading : .trailing))
            .accessibilityElement().accessibilityLabel(label)
    }
}

struct TimeField: View {
    let label: String, value: Double
    let set: (Double) -> Void
    @Local private var text = ""
    @FocusState private var focused: Bool
    var body: some View {
        TextField(label, text: $text).labelsHidden().textFieldStyle(.roundedBorder).monospacedDigit()
            .multilineTextAlignment(.center).frame(width: 74).focused($focused).help("\(label) time. You can type it, like 7:37")
            .onAppear { text = Model.clock(value) }
            .onChange(of: value) { if !focused { text = Model.clock(value) } }
            .onSubmit { commit() }
            .onChange(of: focused) { if !focused { commit() } }
    }
    private func commit() {
        if let s = Model.seconds(text), Model.clock(s) != Model.clock(value) { set(s) }
        text = Model.clock(value)
        focused = false
    }
}

// MARK: - Size

struct SizeButtons: View {
    @EnvironmentObject var model: Model
    @Local private var other = false
    @FocusState private var typing: Bool
    private let sizes: [Double] = [10, 20, 50]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Make it less than").font(.headline)
            HStack(spacing: 8) {
                ForEach(sizes, id: \.self) { mb in
                    choice("\(Int(mb)) MB", on: !other && model.limitMB == mb) { other = false; model.limitMB = mb }
                }
                if other {
                    HStack(spacing: 4) {
                        TextField("Size", value: $model.customMB, format: .number).labelsHidden().textFieldStyle(.plain)
                            .multilineTextAlignment(.trailing).focused($typing).frame(width: 52)
                        Text("MB")
                    }
                    .font(.title3.weight(.semibold)).foregroundStyle(.white).frame(maxWidth: .infinity).frame(height: 48)
                    .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 10))
                    .onChange(of: model.customMB) { model.limitMB = max(1, model.customMB) }
                } else {
                    choice("Other…", on: false) { other = true; model.limitMB = max(1, model.customMB); typing = true }
                }
                choice("Don’t shrink", on: !other && model.limitMB == 0) { other = false; model.limitMB = 0 }
            }
        }
        .onAppear { other = model.limitMB != 0 && !sizes.contains(model.limitMB) }
    }

    private func choice(_ title: String, on: Bool, _ pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            Text(title).font(.title3.weight(.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
                .foregroundStyle(on ? .white : .primary)
                .frame(maxWidth: .infinity).frame(height: 48)
                .background(on ? AnyShapeStyle(Color.accentColor) : AnyShapeStyle(.quaternary), in: RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

// MARK: - Speed

struct SpeedRow: View {
    @EnvironmentObject var model: Model
    @FocusState private var typing: Bool
    var body: some View {
        HStack(spacing: 8) {
            Toggle("Speed it up to be less than", isOn: $model.speedUp).toggleStyle(.checkbox).font(.headline)
            TextField("Minutes", value: $model.maxMinutes, format: .number.precision(.fractionLength(0...1))).labelsHidden()
                .textFieldStyle(.roundedBorder).monospacedDigit().multilineTextAlignment(.center).frame(width: 52).focused($typing)
                .onChange(of: typing) { if typing { model.speedUp = true } }
            Stepper("Minutes", value: $model.maxMinutes, in: 1...600, step: 1) { if $0 { model.speedUp = true } }.labelsHidden()
            Text("minutes")
            Spacer()
            if model.speedUp {
                let s = model.speed
                Text(s == 1 ? "Already short enough" : s <= 1.5 ? "Plays \(rate(s))× faster" : "Plays \(rate(s))× faster, hard to follow")
                    .foregroundStyle(s > 1.5 ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary)).monospacedDigit()
            }
        }
    }
    private func rate(_ s: Double) -> String { String(format: s < 1.1 ? "%.2f" : "%.1f", s) }
}

// MARK: - Bottom

struct BottomBar: View {
    @EnvironmentObject var model: Model
    var body: some View {
        let r = model.recipe, message = message(r)
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 3) {
                Text("\(Model.clock(r.length)) long, \(Model.size(r.currentBytes)) now").monospacedDigit()
                Text(message.text).foregroundStyle(message.bad ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            }
            Spacer()
            Button("Add a video…") { model.choose() }.controlSize(.large)
            Button { model.save() } label: { Text("Save").frame(minWidth: 90) }
                .controlSize(.large).buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(message.stop)
        }
    }

    private func message(_ r: Recipe) -> (text: String, bad: Bool, stop: Bool) {
        if r.canCopy { return (r.limitMB == nil ? "Saves an MP4 copy that opens anywhere." : "Already small enough. Saves an MP4 copy.", false, false) }
        guard r.limitMB != nil else { return ("Keeps the quality.", false, false) }
        guard let outlook = model.outlook else { return ("Checking how it will look…", false, false) }
        switch outlook.look {
        case .same: return ("Will look about the same.", false, false)
        case .softer: return ("Will look a little softer.", false, false)
        case .blurry: return ("Will look blurry. A bigger size will look better.", true, false)
        case .unknown: return (" ", false, false)
        case .impossible(let mb): return ("Too small for a video this long. Try \(mb) MB or more.", true, true)
        }
    }
}

struct Saving: View {
    @EnvironmentObject var model: Model
    let progress: Double, left: String
    var body: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text(progress > 0 ? "Saving, \(Int(progress * 100))%" : "Getting ready…").font(.headline).monospacedDigit()
                ProgressView(value: progress)
                Text(left.isEmpty ? " " : left).foregroundStyle(.secondary)
            }
            Button("Cancel") { model.cancel() }.controlSize(.large).keyboardShortcut(.cancelAction)
        }
    }
}

struct Done: View {
    @EnvironmentObject var model: Model
    let saved: Model.Saved
    var body: some View {
        HStack(spacing: 14) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: saved.url.path)).resizable().frame(width: 52, height: 52)
                .onDrag { NSItemProvider(contentsOf: saved.url) ?? NSItemProvider() }
                .help("Drag this into an upload page or a chat")
            VStack(alignment: .leading, spacing: 3) {
                Text("Saved: \(Model.size(saved.after)), \(Model.clock(saved.length)) long").font(.title3.weight(.semibold)).monospacedDigit()
                Text("\(saved.url.lastPathComponent), was \(Model.size(saved.before))").foregroundStyle(.secondary).lineLimit(2).truncationMode(.middle)
            }
            Spacer()
            Button("Back") { model.state = .editing }.controlSize(.large)
            Button("New video") { model.reset() }.controlSize(.large)
            Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([saved.url]) }
                .controlSize(.large).buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
        }
    }
}
