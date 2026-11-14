package cool.cnb.dshpalm.system

import android.app.ActivityOptions
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.RemoteViews
import cool.cnb.dshpalm.MainActivity
import cool.cnb.dshpalm.R
import cool.cnb.dshpalm.host.HostRuntime

/**
 * M3.3：桌面小组件。
 *
 * 只显示宿主状态和一个入口，不把会话正文/文件写进 RemoteViews。
 * 状态更新由 HostService 的 statusListener 主动推；系统 30 分钟一次的
 * updatePeriodMillis 只是兜底。
 */
class DshWidgetProvider : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_WIDGET_PINNED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            AppWidgetManager.ACTION_APPWIDGET_ENABLED -> refresh(context)
        }
    }

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        refresh(context)
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val status = HostRuntime.status()
        val text = statusText(status)
        for (id in ids) manager.updateAppWidget(id, views(context, text))
    }

    companion object {
        const val ACTION_WIDGET_PINNED = "cool.cnb.dshpalm.action.WIDGET_PINNED"

        fun buildPreviewViews(context: Context): RemoteViews =
            RemoteViews(context.packageName, R.layout.dsh_widget).apply {
                setTextViewText(R.id.widget_title, "问问 Crabstack…")
                setTextViewText(R.id.widget_status, "4×1 桌面搜索栏 · 点击直接提问")
            }

        fun refresh(context: Context, text: String? = null) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, DshWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val label = text ?: statusText(HostRuntime.status())
            for (id in ids) manager.updateAppWidget(id, views(context, label))
        }

        private fun statusText(status: HostRuntime.Status): String = when {
            status.engine == "failed" || status.bridge == "failed" -> status.error ?: "引擎出错"
            status.engine == "ready" && status.bridge == "ready" -> "已就绪 · 点一下打开"
            status.phase.isNotBlank() -> status.phase
            else -> "轻引擎"
        }

        private fun views(context: Context, text: String): RemoteViews =
            RemoteViews(context.packageName, R.layout.dsh_widget).apply {
                setTextViewText(R.id.widget_title, "问问 Crabstack… 搜索或输入问题")
                setTextViewText(R.id.widget_status, text)
                val quickSearchIntent = openQuickSearch(context)
                setOnClickPendingIntent(R.id.widget_root, quickSearchIntent)
                setOnClickPendingIntent(R.id.widget_logo, quickSearchIntent)
                setOnClickPendingIntent(R.id.widget_search_box, quickSearchIntent)
                setOnClickPendingIntent(R.id.widget_btn_new, openApp(context, newChat = true))
            }

        private fun balAllowedOptions(): Bundle? {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return null
            return ActivityOptions.makeBasic()
                .setPendingIntentBackgroundActivityStartMode(
                    ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED,
                )
                .toBundle()
        }

        private fun openQuickSearch(context: Context): PendingIntent {
            val intent = Intent(context, QuickSearchActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            val options = balAllowedOptions()
            return if (options != null) {
                PendingIntent.getActivity(context, 4706, intent, flags, options)
            } else {
                PendingIntent.getActivity(context, 4706, intent, flags)
            }
        }

        private fun openApp(context: Context, newChat: Boolean = false): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).apply {
                action = Intent.ACTION_VIEW
                data = Uri.parse("dshpalm://session?source=widget&newChat=$newChat&focus=true")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val requestCode = if (newChat) 4707 else 4708
            val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            val options = balAllowedOptions()
            return if (options != null) {
                PendingIntent.getActivity(context, requestCode, intent, flags, options)
            } else {
                PendingIntent.getActivity(context, requestCode, intent, flags)
            }
        }
    }
}
