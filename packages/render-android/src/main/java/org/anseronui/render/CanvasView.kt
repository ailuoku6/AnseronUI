package org.anseronui.render

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.view.Choreographer
import android.view.View
import org.json.JSONObject

internal fun nextFrame(complete: NativeCompletion): () -> Unit {
    val clock = Choreographer.getInstance()
    val callback = Choreographer.FrameCallback { nanos -> complete(Result.success(nanos / 1_000_000.0)) }
    clock.postFrameCallback(callback)
    return { clock.removeFrameCallback(callback) }
}

internal class CanvasView(context: Context) : View(context), AndroidNativeComponent {
    override val view: View get() = this
    private var commands = DoubleArray(0)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeMiter = 10f }
    private val clear = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR) }
    private val path = Path()
    private val sizes = intArrayOf(1, 3, 3, 1, 2, 3, 7, 5, 6, 7)

    override fun setProps(props: JSONObject) {
        val data = props.getJSONArray("commands")
        val values = DoubleArray(data.length()) { data.getDouble(it) }
        require(values.all { it.isFinite() && kotlin.math.abs(it) <= 4294967295.0 })
        var i = 0
        while (i < values.size) {
            val op = values[i].toInt()
            require(op in sizes.indices && op.toDouble() == values[i] && i + sizes[op] <= values.size)
            i += sizes[op]
            if (op == 5 || op == 9) require(values[i-1] > 0)
        }
        commands = values
        invalidate()
    }

    override fun invoke(method: String, args: Any?, complete: NativeCompletion): (() -> Unit)? {
        require(method == "draw")
        setProps(args as JSONObject)
        complete(Result.success(null))
        return null
    }

    private fun brush(color: Double, width: Float = 0f): Paint {
        paint.color = Integer.rotateRight(color.toLong().toInt(), 8)
        paint.style = if (width > 0) Paint.Style.STROKE else Paint.Style.FILL
        paint.strokeWidth = width
        return paint
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // Keep clearRect local to the picture, including on hardware canvases.
        val layer = canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)
        val scale = resources.displayMetrics.density
        canvas.scale(scale, scale)
        path.rewind()
        val a = commands
        var i = 0
        while (i < a.size) {
            val op = a[i].toInt()
            fun at(n: Int) = a[i+n].toFloat()
            when (op) {
                0 -> path.rewind()
                1 -> path.moveTo(at(1), at(2))
                2 -> path.lineTo(at(1), at(2))
                3 -> path.close()
                4 -> canvas.drawPath(path, brush(a[i+1]))
                5 -> canvas.drawPath(path, brush(a[i+1], at(2)))
                6 -> path.cubicTo(at(1), at(2), at(3), at(4), at(5), at(6))
                7, 8, 9 -> canvas.drawRect(at(1), at(2), at(1)+at(3), at(2)+at(4),
                    if (op == 7) clear else brush(a[i+5], if (op == 9) at(6) else 0f))
            }
            i += sizes[op]
        }
        canvas.restoreToCount(layer)
    }
}
