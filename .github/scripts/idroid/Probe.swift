import Foundation
#if os(iOS)
import UIKit
typealias Renderer = IOSRenderer
#else
import AppKit
typealias Renderer = MacOSRenderer
#endif

// Use a real renderer and the same logical frame on both displays. A plain
// desktop, a launch image, or just the first commit must never pass the test.
@MainActor func render(_ renderer: Renderer, size: CGSize) throws {
    let x = (size.width - 280) / 2
    let y = (size.height - 200) / 2
    var commands: [[String: Any]] = []
    func add(_ id: Int, _ kind: String, _ frame: CGRect, _ props: [String: Any]) {
        commands += [
            ["type":"CreateNode", "nodeId":id, "kind":kind],
            ["type":"SetProps", "nodeId":id, "props":props],
            ["type":"InsertChild", "nodeId":id, "parentId":0, "index":id - 1],
            ["type":"SetFrame", "nodeId":id, "frame":["x":frame.minX, "y":frame.minY,
                "width":frame.width, "height":frame.height]]
        ]
    }
    add(1, "View", CGRect(x:x, y:y, width:140, height:100), ["backgroundColor":"#ff0000"])
    add(2, "View", CGRect(x:x+140, y:y, width:140, height:100), ["backgroundColor":"#0000ff"])
    add(3, "Text", CGRect(x:x, y:y+100, width:280, height:100),
        ["backgroundColor":"#ff0000", "text":"", "fontSize":32, "textAlign":"center", "color":"#ffffff"])
    try renderer.applyJSON(JSONSerialization.data(withJSONObject:[
        "type":"Commit", "revision":1, "commands":commands
    ]))
    try renderer.applyJSON(JSONSerialization.data(withJSONObject:[
        "type":"Commit", "revision":2, "commands":[
            ["type":"PatchProps", "nodeId":3, "set":["backgroundColor":"#008040","text":"AnseronUI"], "unset":[]]
        ]
    ]))
}

#if os(iOS)
@main @MainActor final class Probe: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    var renderer: Renderer?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey:Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        self.window = window
        let controller = UIViewController()
        window.rootViewController = controller
        window.makeKeyAndVisible()
        let root = controller.view!
        root.backgroundColor = .black
        let renderer = Renderer(root:root)
        self.renderer = renderer
        try! render(renderer, size:root.bounds.size)
        return true
    }
}
#else
@main @MainActor enum Probe {
    static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        guard let screen = NSScreen.main else { fatalError("AppKit has no active screen") }
        let window = NSWindow(contentRect:screen.frame, styleMask:.borderless, backing:.buffered, defer:false)
        window.backgroundColor = .black
        let root = FlippedView(frame:window.contentView!.bounds)
        window.contentView = root
        let renderer = Renderer(root:root)
        try render(renderer, size:root.bounds.size)
        window.orderFrontRegardless()
        root.layoutSubtreeIfNeeded()
        root.displayIfNeeded()
        if let path = ProcessInfo.processInfo.environment["PROBE_OUTPUT"] {
            let bitmap = root.bitmapImageRepForCachingDisplay(in:root.bounds)!
            root.cacheDisplay(in:root.bounds, to:bitmap)
            try bitmap.representation(using:.png, properties:[:])!.write(to:URL(fileURLWithPath:path))
            window.orderOut(nil)
            return
        }
        withExtendedLifetime((renderer,window)) { app.run() }
    }
}
#endif
