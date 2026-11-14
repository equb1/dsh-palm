package cool.cnb.dshpalm

/** 进程内前台状态：由 ActivityLifecycleCallbacks 维护，悬浮窗据此显隐。 */
object AppVisibility {
    @Volatile
    var foreground: Boolean = false

    private var resumed = 0
    private var listener: ((Boolean) -> Unit)? = null

    @Synchronized
    fun setListener(cb: ((Boolean) -> Unit)?) {
        listener = cb
    }

    @Synchronized
    fun onActivityResumed() {
        resumed += 1
        val changed = !foreground
        foreground = true
        if (changed) listener?.invoke(true)
    }

    @Synchronized
    fun onActivityPaused() {
        resumed = (resumed - 1).coerceAtLeast(0)
        val next = resumed > 0
        val changed = foreground != next
        foreground = next
        if (changed) listener?.invoke(next)
    }
}
