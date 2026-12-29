import AppKit
// Draws the app icon: a film strip held between two yellow trim handles.
let out = CommandLine.arguments[1]
for (name, px) in [("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128), ("128x128@2x", 256), ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)] {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let k = CGFloat(px) / 1024
    func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat, _ c: NSColor) {
        c.setFill(); NSBezierPath(roundedRect: NSRect(x: x * k, y: y * k, width: w * k, height: h * k), xRadius: r * k, yRadius: r * k).fill()
    }
    let yellow = NSColor(red: 1, green: 0.8, blue: 0.1, alpha: 1), ink = NSColor(red: 0.12, green: 0.15, blue: 0.2, alpha: 1)
    box(100, 100, 824, 824, 185, ink)
    box(292, 372, 440, 280, 30, yellow)
    box(352, 402, 320, 220, 6, NSColor(red: 0.36, green: 0.62, blue: 0.95, alpha: 1))
    box(454, 402, 8, 220, 0, ink); box(562, 402, 8, 220, 0, ink)
    for (x, s) in [(CGFloat(212), CGFloat(1)), (812, -1)] {   // arrows pushing inwards
        let p = NSBezierPath(); p.lineWidth = 34 * k; p.lineCapStyle = .round; p.lineJoinStyle = .round
        p.move(to: NSPoint(x: (x - 26 * s) * k, y: 582 * k)); p.line(to: NSPoint(x: (x + 32 * s) * k, y: 512 * k)); p.line(to: NSPoint(x: (x - 26 * s) * k, y: 442 * k))
        NSColor.white.setStroke(); p.stroke()
    }
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/icon_\(name).png"))
}
