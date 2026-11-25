package cool.cnb.dshpalm.system

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import cool.cnb.dshpalm.MainActivity
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 桌宠「截屏直问」单次短生命周期 MediaProjection 前台服务。
 *
 * 严格遵循 Android 14–16 规范：
 * 1. 仅在 ScreenCaptureActivity 拿到 RESULT_OK 后启动；
 * 2. 立即进入 FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION 前台态；
 * 3. 先 registerCallback 再 createVirtualDisplay；
 * 4. 捕获 1 帧并处理 rowStride 对齐落盘后，立刻释放投影并停掉自身，同时拉回 MainActivity。
 */
class ScreenCaptureService : Service() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val finished = AtomicBoolean(false)
    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var timeoutRunnable: Runnable? = null

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            cleanupAndStop(null)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED
        val resultData = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            FloatPetService.setSuppressedForCapture(this, false)
            stopSelf(startId)
            return START_NOT_STICKY
        }

        startCaptureForeground()
        FloatPetService.setSuppressedForCapture(this, true)

        val watchdog = Runnable {
            cleanupAndStop(null)
        }
        timeoutRunnable = watchdog
        mainHandler.postDelayed(watchdog, 6_000L)

        // 延迟 ~220ms 等系统授权弹窗完全淡出且桌宠已隐藏后再截 1 帧
        mainHandler.postDelayed({
            captureOnce(resultCode, resultData)
        }, 240L)

        return START_NOT_STICKY
    }

    private fun startCaptureForeground() {
        createChannel()
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val notification = builder
            .setContentTitle("Crabstack 截屏直问")
            .setContentText("正在捕获当前屏幕画面…")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "桌宠截屏直问",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "单次屏幕截图期间的临时状态通知"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun captureOnce(resultCode: Int, resultData: Intent) {
        if (finished.get()) return
        try {
            val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
            val projection = mgr?.getMediaProjection(resultCode, resultData)
            if (projection == null) {
                cleanupAndStop(null)
                return
            }
            mediaProjection = projection
            // targetSdk 34+ 要求先注册 callback 再创建 VirtualDisplay
            projection.registerCallback(projectionCallback, mainHandler)

            val dm = resources.displayMetrics
            val width = dm.widthPixels.coerceAtLeast(1)
            val height = dm.heightPixels.coerceAtLeast(1)
            val density = dm.densityDpi.coerceAtLeast(160)

            val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
            imageReader = reader
            reader.setOnImageAvailableListener({ r ->
                if (finished.get()) return@setOnImageAvailableListener
                val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                var savedPath: String? = null
                try {
                    val planes = image.planes
                    if (planes.isNotEmpty()) {
                        val buffer = planes[0].buffer
                        val pixelStride = planes[0].pixelStride.coerceAtLeast(4)
                        val rowStride = planes[0].rowStride
                        val rowPadding = (rowStride - pixelStride * width).coerceAtLeast(0)
                        val rawBitmap = Bitmap.createBitmap(
                            width + rowPadding / pixelStride,
                            height,
                            Bitmap.Config.ARGB_8888,
                        )
                        rawBitmap.copyPixelsFromBuffer(buffer)
                        val cropped = if (rowPadding > 0) {
                            Bitmap.createBitmap(rawBitmap, 0, 0, width, height).also {
                                rawBitmap.recycle()
                            }
                        } else {
                            rawBitmap
                        }
                        val dir = File(cacheDir, "captures").apply { mkdirs() }
                        val outFile = File(dir, "pet-shot-${System.currentTimeMillis()}.png")
                        FileOutputStream(outFile).use { fos ->
                            cropped.compress(Bitmap.CompressFormat.PNG, 95, fos)
                        }
                        cropped.recycle()
                        savedPath = outFile.absolutePath
                    }
                } catch (_: Throwable) {
                    savedPath = null
                } finally {
                    runCatching { image.close() }
                }
                cleanupAndStop(savedPath)
            }, mainHandler)

            virtualDisplay = projection.createVirtualDisplay(
                "dsh-palm-pet-capture",
                width,
                height,
                density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                mainHandler,
            )
        } catch (_: Throwable) {
            cleanupAndStop(null)
        }
    }

    private fun cleanupAndStop(capturedPath: String?) {
        if (!finished.compareAndSet(false, true)) return
        timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        timeoutRunnable = null

        runCatching { imageReader?.setOnImageAvailableListener(null, null) }
        runCatching { virtualDisplay?.release() }
        virtualDisplay = null
        runCatching { imageReader?.close() }
        imageReader = null
        runCatching { mediaProjection?.unregisterCallback(projectionCallback) }
        runCatching { mediaProjection?.stop() }
        mediaProjection = null

        FloatPetService.setSuppressedForCapture(this, false)
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        runCatching { stopSelf() }

        if (!capturedPath.isNullOrBlank()) {
            val fileUri = Uri.fromFile(File(capturedPath)).toString()
            val deepLink = Uri.Builder()
                .scheme("dshpalm")
                .authority("session")
                .appendQueryParameter("source", "pet_float")
                .appendQueryParameter("action", "screenshot")
                .appendQueryParameter("file", fileUri)
                .build()
            val launch = Intent(this, MainActivity::class.java).apply {
                action = Intent.ACTION_VIEW
                data = deepLink
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            runCatching { startActivity(launch) }
        }
    }

    override fun onDestroy() {
        cleanupAndStop(null)
        super.onDestroy()
    }

    companion object {
        const val CHANNEL_ID = "dsh-palm-capture"
        const val NOTIFICATION_ID = 4709
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"

        fun start(context: Context, resultCode: Int, data: Intent) {
            val intent = Intent(context, ScreenCaptureService::class.java).apply {
                putExtra(EXTRA_RESULT_CODE, resultCode)
                putExtra(EXTRA_RESULT_DATA, data)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }
}
