import UIKit

@main final class AppDelegate: AnseronUIAppDelegate {}

final class AppSceneDelegate: AnseronUISceneDelegate {
    override func makeRootViewController() -> UIViewController {
        AnseronUIViewController(buildId: "__BUILD_ID__", extensions: AnseronUIPlugins.makeExtensions())
    }
}
