package org.anseronui.demo

import android.app.Activity
import android.app.UiAutomation
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.platform.app.InstrumentationRegistry

/** A resumed Activity can still be behind a system dialog on a cold AVD. */
internal object TestWindow {
    private fun currentFocus(automation: UiAutomation): String {
        val pipe = automation.executeShellCommand("dumpsys window displays")
        return ParcelFileDescriptor.AutoCloseInputStream(pipe).bufferedReader().use { reader ->
            reader.readLines().firstOrNull { it.contains("mCurrentFocus=") }?.trim() ?: "unknown focus"
        }
    }

    fun isSystemUiAnr(hardware: String, focus: String): Boolean =
        hardware in setOf("ranchu", "goldfish") &&
            focus.startsWith("mCurrentFocus=Window{") &&
            focus.endsWith(" Application Not Responding: com.android.systemui}")

    @JvmStatic fun awaitFocus(activity: Activity) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val start = SystemClock.uptimeMillis()
        var inspected = false
        while (SystemClock.uptimeMillis() - start < 10000) {
            var focused = false
            instrumentation.runOnMainSync { focused = activity.hasWindowFocus() }
            if (focused) return
            if (!inspected && SystemClock.uptimeMillis() - start >= 500) {
                inspected = true
                val automation = instrumentation.uiAutomation
                val focus = currentFocus(automation)
                Log.w("AnseronUITest", "Waiting for app window: $focus")
                // Only choose Wait on the emulator's System UI startup ANR.
                // Never dismiss the app's own ANR or click arbitrary screen coordinates.
                if (isSystemUiAnr(Build.HARDWARE, focus)) {
                    val wait = automation.rootInActiveWindow
                        ?.findAccessibilityNodeInfosByViewId("android:id/aerr_wait")
                        ?.singleOrNull { it.packageName == "android" && it.isEnabled && it.isClickable }
                    if (wait != null && currentFocus(automation) == focus) {
                        wait.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    }
                }
            }
            SystemClock.sleep(50)
        }
        throw AssertionError("Demo window never received focus: ${currentFocus(instrumentation.uiAutomation)}")
    }
}
