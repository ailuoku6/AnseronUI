package org.anseronui.exampleswitch

import android.content.Context
import android.widget.Switch
import org.anseronui.render.AndroidNativeComponent
import org.anseronui.render.AndroidPlatformExtensions
import org.anseronui.render.NativeCompletion
import org.json.JSONObject

object SwitchPlugin {
    fun createExtensions(context: Context) = AndroidPlatformExtensions(
        components = mapOf("Example.Switch" to { host, emit -> ExampleSwitch(host, emit) })
    )
}

private class ExampleSwitch(context: Context, emit: (String, Any?) -> Unit) : AndroidNativeComponent {
    override val view = Switch(context)
    private var applying = false

    init {
        view.setOnCheckedChangeListener { _, value -> if (!applying) emit("change", value) }
    }

    override fun setProps(props: JSONObject) {
        applying = true
        try { view.isChecked = props.optBoolean("value") }
        finally { applying = false }
    }

    override fun invoke(method: String, args: Any?, complete: NativeCompletion): (() -> Unit)? {
        require(method == "getValue") { "UNSUPPORTED_METHOD: $method" }
        complete(Result.success(view.isChecked))
        return null
    }

    override fun dispose() { view.setOnCheckedChangeListener(null) }
}
