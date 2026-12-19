import AppKit
import AnseronUICoreC

@MainActor final class CanvasView: NSView, MacOSNativeComponent {
    private var commands: [Double] = []
    var view: NSView { self }
    override var isFlipped: Bool { true }

    func setProps(_ props: [String: Any]) throws {
        guard let values = props["commands"] as? [Double],
              anseronui_canvas_validate(values, values.count) else { throw NativeExtensionError.invalidArguments }
        commands = values
        needsDisplay = true
    }

    func invoke(_ method: String, args: Any, completion: @escaping NativeCompletion) throws -> (() -> Void)? {
        guard method == "draw", let props = args as? [String: Any] else { throw NativeExtensionError.invalidArguments }
        try setProps(props)
        completion(.success(NSNull()))
        return nil
    }

    override func draw(_ rect: CGRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        anseronui_canvas_paint(context, commands, commands.count)
    }
}

@MainActor final class FrameRequest: NSObject {
    private var completion: NativeCompletion?
    private var link: CADisplayLink?
    private var fallback: DispatchWorkItem?

    static func schedule(_ view: NSView, _ completion: @escaping NativeCompletion) -> () -> Void {
        let request = FrameRequest()
        request.completion = completion
        let link = view.displayLink(target: request, selector: #selector(fire(_:)))
        request.link = link
        link.add(to: .main, forMode: .common)
        // AppKit can suppress display ticks for occluded windows or a sleeping screen.
        // Keep a visible page responsive at reduced cadence until ticks resume.
        let fallback = DispatchWorkItem { [weak request] in request?.finish(CACurrentMediaTime()) }
        request.fallback = fallback
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(100), execute: fallback)
        return { request.finish(nil) }
    }

    @objc private func fire(_ link: CADisplayLink) { finish(link.timestamp) }

    private func finish(_ time: CFTimeInterval?) {
        guard let callback = completion else { return }
        completion = nil
        link?.invalidate()
        link = nil
        fallback?.cancel()
        fallback = nil
        if let time { callback(.success(time * 1000)) }
    }
}
