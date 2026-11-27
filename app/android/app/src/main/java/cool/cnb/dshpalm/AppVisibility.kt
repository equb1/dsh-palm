package cool.cnb.dshpalm

import java.util.concurrent.CopyOnWriteArrayList

/** 进程内前台状态：由 ActivityLifecycleCallbacks 维护，悬浮窗与后台保活据此联动。 */
object AppVisibility {
    @Volatile
    var foreground: Boolean = false

    private var resumed = 0
    private var listener: ((Boolean) -> Unit)? = null
    private val extraListeners = CopyOnWriteArrayList<(Boolean) -> Unit>()

    @Synchronized
    fun setListener(cb: ((Boolean) -> Unit)?) {
        listener = cb
    }

    fun addListener(cb: (Boolean) -> Unit) {
        extraListeners.addIfAbsent(cb)
    }

    fun removeListener(cb: (Boolean) -> Unit) {
        extraListeners.remove(cb)
    }

    private fun notifyChanged(fg: Boolean) {
        listener?.invoke(fg)
        for (l in extraListeners) {
            runCatching { l.invoke(fg) }
        }
    }

    @Synchronized
    fun onActivityResumed() {
        resumed += 1
        val changed = !foreground
        foreground = true
        if (changed) notifyChanged(true)
    }

    @Synchronized
    fun onActivityPaused() {
        resumed = (resumed - 1).coerceAtLeast(0)
        val next = resumed > 0
        val changed = foreground != next
        foreground = next
        if (changed) notifyChanged(false)
    }
}
