package __APPLICATION_ID__

import org.anseronui.generated.AnseronUIPlugins
import org.anseronui.render.AnseronUIActivity

class MainActivity : AnseronUIActivity() {
    override val bundleBuildId = "__BUILD_ID__"
    override val logTag = "__APP_NAME__"
    override fun makeExtensions() = AnseronUIPlugins.makeExtensions(this)
}
