import AppKit

@main @MainActor final class AppDelegate: AnseronUIAppDelegate {
    static func main() { AppDelegate().run() }
    override func makeExtensions() -> MacOSPlatformExtensions { AnseronUIPlugins.makeExtensions() }
}
