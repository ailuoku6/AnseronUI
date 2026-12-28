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
@MainActor func render(_ renderer: Renderer, size: CGSize, output: URL, layout: () -> Void) throws {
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
    // Alternate the text so every measured commit changes a native view.
    // Time JSON decoding, applying the update and synchronous layout only.
    var samples: [Double] = []
    for i in 0..<72 {
        let patch = try JSONSerialization.data(withJSONObject:[
            "type":"Commit", "revision":i + 2, "commands":[
                ["type":"PatchProps", "nodeId":3,
                 "set":["backgroundColor":"#008040", "text":i % 2 == 0 ? "Layout" : "AnseronUI"], "unset":[]]
            ]
        ])
        let start = DispatchTime.now().uptimeNanoseconds
        try renderer.applyJSON(patch)
        layout()
        let elapsed = DispatchTime.now().uptimeNanoseconds - start
        if i >= 8 { samples.append(Double(elapsed) / 1_000_000) }
    }
    let report = try JSONSerialization.data(withJSONObject:["patchLayoutMs":samples])
    try report.write(to:output.deletingPathExtension().appendingPathExtension("json"), options:.atomic)
}

#if os(iOS)
@main @MainActor final class Probe: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name:nil, sessionRole:session.role)
        configuration.delegateClass = ProbeScene.self
        return configuration
    }
}

@MainActor final class ProbeScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    var renderer: Renderer?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene:scene)
        self.window = window
        let controller = UIViewController()
        window.rootViewController = controller
        window.makeKeyAndVisible()
        let root = controller.view!
        root.backgroundColor = .black
        let renderer = Renderer(root:root)
        self.renderer = renderer
        let output = FileManager.default.urls(for:.documentDirectory, in:.userDomainMask)[0]
            .appendingPathComponent("AnseronRenderProbe.png")
        try! render(renderer, size:root.bounds.size, output:output) { root.layoutIfNeeded() }
        // Capture the actual UIKit layers independently of SpringBoard and
        // display composition. A panel screenshot is still required in CI.
        let image = UIGraphicsImageRenderer(bounds:root.bounds).image { context in
            root.layer.render(in:context.cgContext)
        }
        try? image.pngData()?.write(to:output, options:.atomic)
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
        let env = ProcessInfo.processInfo.environment
        let output = URL(fileURLWithPath:env["PROBE_OUTPUT"] ?? NSTemporaryDirectory() + "AnseronRenderProbe.png")
        try render(renderer, size:root.bounds.size, output:output) { root.layoutSubtreeIfNeeded() }
        window.orderFrontRegardless()
        root.layoutSubtreeIfNeeded()
        root.displayIfNeeded()
        if env["PROBE_OUTPUT"] != nil {
            let bitmap = root.bitmapImageRepForCachingDisplay(in:root.bounds)!
            root.cacheDisplay(in:root.bounds, to:bitmap)
            try bitmap.representation(using:.png, properties:[:])!.write(to:output)
            if env["PROBE_STAY_OPEN"] != "1" {
                window.orderOut(nil)
                return
            }
        }
        withExtendedLifetime((renderer,window)) { app.run() }
    }
}
#endif
