package org.anseronui.render

import android.content.Context
import android.view.View
import android.widget.DatePicker
import android.widget.LinearLayout
import android.widget.TimePicker
import org.json.JSONObject
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle

internal class AndroidDateTimePicker(
    context: Context,
    private val emit: (String, Any?) -> Unit
) : AndroidNativeComponent {
    private val formatter = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm").withResolverStyle(ResolverStyle.STRICT)
    private var selected = LocalDateTime.now().withSecond(0).withNano(0)
    private var updating = false
    private val date = DatePicker(context).apply { contentDescription = "Date" }
    private val time = TimePicker(context).apply {
        setIs24HourView(true)
        contentDescription = "Time"
    }
    override val view: View = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        addView(date, LinearLayout.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        addView(time, LinearLayout.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    init {
        date.init(selected.year, selected.monthValue - 1, selected.dayOfMonth) { _, year, month, day ->
            if (!updating) {
                selected = selected.withYear(year).withMonth(month + 1).withDayOfMonth(day)
                publish()
            }
        }
        time.setOnTimeChangedListener { _, hour, minute ->
            if (!updating) {
                selected = selected.withHour(hour).withMinute(minute)
                publish()
            }
        }
    }

    override fun setProps(props: JSONObject) {
        if (props.has("value")) {
            val next = runCatching { LocalDateTime.parse(props.getString("value"), formatter) }.getOrElse { error("INVALID_ARGUMENT") }
            if (next != selected) {
                selected = next
                updating = true
                date.updateDate(next.year, next.monthValue - 1, next.dayOfMonth)
                time.hour = next.hour; time.minute = next.minute
                updating = false
            }
        }
        val enabled = !props.optBoolean("disabled", false)
        date.isEnabled = enabled; time.isEnabled = enabled
    }

    private fun publish() = emit("change", formatter.format(selected))

    override fun dispose() {
        date.init(selected.year, selected.monthValue - 1, selected.dayOfMonth, null)
        time.setOnTimeChangedListener(null)
    }
}
