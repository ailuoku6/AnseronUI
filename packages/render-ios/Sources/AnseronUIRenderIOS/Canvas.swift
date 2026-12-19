import UIKit
import AnseronUICoreC

@MainActor final class CanvasView: UIView, IOSNativeComponent {
    private var commands: [Double] = []
    var view: UIView { self }
    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        contentMode = .redraw
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) unavailable") }

    func setProps(_ props: [String: Any]) throws {
        guard let values = props["commands"] as? [Double],
              anseronui_canvas_validate(values, values.count) else { throw NativeExtensionError.invalidArguments }
        commands = values
        setNeedsDisplay()
    }

    func invoke(_ method: String, args: Any, completion: @escaping NativeCompletion) throws -> (() -> Void)? {
        guard method == "draw", let props = args as? [String: Any] else { throw NativeExtensionError.invalidArguments }
        try setProps(props)
        completion(.success(NSNull()))
        return nil
    }

    override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        anseronui_canvas_paint(context, commands, commands.count)
    }
}

@MainActor final class FrameRequest: NSObject {
    private var completion: NativeCompletion?
    static func schedule(_ completion: @escaping NativeCompletion) -> () -> Void {
        let request = FrameRequest()
        request.completion = completion
        let link = CADisplayLink(target: request, selector: #selector(fire(_:)))
        link.add(to: .main, forMode: .common)
        return { request.completion = nil; link.invalidate() }
    }

    @objc private func fire(_ link: CADisplayLink) {
        link.invalidate()
        completion?(.success(link.timestamp * 1000))
        completion = nil
    }
}
