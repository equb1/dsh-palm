package cool.cnb.dshpalm.system

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.TypedValue
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import cool.cnb.dshpalm.MainActivity
import cool.cnb.dshpalm.R
import cool.cnb.dshpalm.host.HostModule
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * 桌面常驻桌宠悬浮窗服务：
 * 1. EdgeSnap 边缘平滑吸附 + 惯性动画
 * 2. 像素艺术 Nearest-Neighbor 锐利渲染
 * 3. 触觉震动与状态气泡
 * 4. 长按 4 向扇形快捷轮盘（回活跃会话 / 截屏直问 / 语音速记 / 收起）
 */
class FloatPetService : Service() {

    private var windowManager: WindowManager? = null
    private var floatView: View? = null
    private var petLayoutParams: WindowManager.LayoutParams? = null
    private var menuOverlayView: FrameLayout? = null
    private var petImageView: ImageView? = null
    private var bubbleTextView: TextView? = null
    private var vibrator: Vibrator? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var hideBubbleRunnable: Runnable? = null

    private var pack: PetPackSpec? = null
    private var anim: PetAnimationSpec? = null
    private var sheetBitmap: Bitmap? = null
    private var sheetName: String? = null
    private var frameIndex = 0
    private var frameRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        activeInstance = WeakReference(this)
        initVibrator()
        initFloatingWindow()
    }

    private fun initVibrator() {
        vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            vm?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }

    private fun triggerHaptic(durationMs: Long = 15) {
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator?.vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vibrator?.vibrate(durationMs)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_VISIBLE) {
            syncPetVisibility(intent.getBooleanExtra(EXTRA_VISIBLE, true))
            return START_STICKY
        }
        val role = intent?.getStringExtra(EXTRA_ROLE) ?: currentRole
        val state = intent?.getStringExtra(EXTRA_STATE) ?: currentState
        currentRole = role
        currentState = state
        applyState(role, state)
        return START_STICKY
    }

    private fun syncPetVisibility(explicitVisible: Boolean? = null) {
        val allowedVisible = explicitVisible ?: !cool.cnb.dshpalm.AppVisibility.foreground
        if (!allowedVisible || suppressedForCapture) {
            closeFanMenu()
            floatView?.visibility = View.GONE
        } else {
            floatView?.visibility = View.VISIBLE
        }
    }

    private fun launchDeepLink(action: String) {
        val appIntent = Intent(this, MainActivity::class.java).apply {
            this.action = Intent.ACTION_VIEW
            data = Uri.parse("dshpalm://session?source=pet_float&action=$action")
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        runCatching { startActivity(appIntent) }
    }

    private fun openFanMenu() {
        val wm = windowManager ?: return
        val params = petLayoutParams ?: return
        closeFanMenu()

        val dm = resources.displayMetrics
        val density = dm.density.coerceAtLeast(1f)
        val screenW = dm.widthPixels
        val screenH = dm.heightPixels
        val vw = (floatView?.width ?: (58 * density).toInt()).coerceAtLeast(1)
        val vh = (floatView?.height ?: (50 * density).toInt()).coerceAtLeast(1)
        val centerX = params.x + vw / 2f
        val centerY = params.y + vh / 2f
        val onLeftHalf = centerX < screenW / 2f

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.argb(88, 9, 14, 24))
            isClickable = true
            setOnClickListener { closeFanMenu() }
        }

        data class MenuAction(
            val id: String,
            val glyph: String,
            val label: String,
            val accentHex: Int,
            val angleDeg: Double,
        )

        val baseAngles = listOf(-64.0, -21.0, 21.0, 64.0)
        val actions = listOf(
            MenuAction("resume", "💬", "回会话", Color.parseColor("#2563EB"), baseAngles[0]),
            MenuAction("screenshot", "📸", "截屏问", Color.parseColor("#0EA5E9"), baseAngles[1]),
            MenuAction("voice", "🎙", "语音", Color.parseColor("#10B981"), baseAngles[2]),
            MenuAction("hide", "✕", "收起", Color.parseColor("#64748B"), baseAngles[3]),
        )

        val radiusPx = 94f * density
        val btnW = (62f * density).toInt()
        val btnH = (62f * density).toInt()

        actions.forEachIndexed { idx, item ->
            val deg = if (onLeftHalf) item.angleDeg else (180.0 - item.angleDeg)
            val rad = Math.toRadians(deg)
            val targetCenterX = centerX + radiusPx * cos(rad).toFloat()
            val targetCenterY = centerY + radiusPx * sin(rad).toFloat()
            val left = (targetCenterX - btnW / 2f).toInt().coerceIn((10 * density).toInt(), screenW - btnW - (10 * density).toInt())
            val top = (targetCenterY - btnH / 2f).toInt().coerceIn((36 * density).toInt(), screenH - btnH - (36 * density).toInt())

            val pill = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(Color.argb(242, 20, 28, 42))
                    setStroke((1.5f * density).toInt().coerceAtLeast(1), item.accentHex)
                }
                elevation = 10f * density
                isClickable = true
                alpha = 0f
                scaleX = 0.35f
                scaleY = 0.35f
                setOnClickListener {
                    triggerHaptic(16)
                    closeFanMenu()
                    when (item.id) {
                        "resume" -> launchDeepLink("resume")
                        "screenshot" -> {
                            setSuppressedForCapture(this@FloatPetService, true)
                            val capIntent = Intent(this@FloatPetService, ScreenCaptureActivity::class.java).apply {
                                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION
                            }
                            runCatching { startActivity(capIntent) }
                        }
                        "voice" -> launchDeepLink("voice")
                        "hide" -> {
                            HostModule.notifyFloatingPetClosed()
                            stop(this@FloatPetService)
                        }
                    }
                }
            }

            val glyphView = TextView(this).apply {
                text = item.glyph
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                gravity = Gravity.CENTER
            }
            val labelView = TextView(this).apply {
                text = item.label
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
                gravity = Gravity.CENTER
            }
            pill.addView(glyphView)
            pill.addView(labelView)

            val lp = FrameLayout.LayoutParams(btnW, btnH).apply {
                leftMargin = left
                topMargin = top
            }
            root.addView(pill, lp)

            pill.animate()
                .alpha(1f)
                .scaleX(1f)
                .scaleY(1f)
                .setStartDelay((idx * 35).toLong())
                .setDuration(190L)
                .setInterpolator(OvershootInterpolator(1.15f))
                .start()
        }

        val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val overlayParams = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            layoutType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        )
        runCatching {
            wm.addView(root, overlayParams)
            menuOverlayView = root
        }
    }

    private fun closeFanMenu() {
        val overlay = menuOverlayView ?: return
        menuOverlayView = null
        runCatching { windowManager?.removeView(overlay) }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun initFloatingWindow() {
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val inflater = LayoutInflater.from(this)
        floatView = inflater.inflate(R.layout.float_pet, null)
        petImageView = floatView?.findViewById(R.id.float_pet_img)
        bubbleTextView = floatView?.findViewById(R.id.float_pet_bubble)

        val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            layoutType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 24
            y = 400
        }
        petLayoutParams = params

        val density = resources.displayMetrics.density
        fun clampParams(targetX: Int, targetY: Int): Pair<Int, Int> {
            val dm = resources.displayMetrics
            val vw = (floatView?.width ?: (72 * density).toInt()).coerceAtLeast(1)
            val vh = (floatView?.height ?: (72 * density).toInt()).coerceAtLeast(1)
            val minX = 12
            val maxX = (dm.widthPixels - vw - 12).coerceAtLeast(minX)
            val minY = (44 * density).toInt()
            val maxY = (dm.heightPixels - vh - (64 * density).toInt()).coerceAtLeast(minY)
            return targetX.coerceIn(minX, maxX) to targetY.coerceIn(minY, maxY)
        }

        var initialX = 0
        var initialY = 0
        var initialTouchX = 0f
        var initialTouchY = 0f
        var isDragging = false
        val longPressTimeout = ViewConfiguration.getLongPressTimeout().toLong()
        var longPressTriggered = false

        val longPressRunnable = Runnable {
            longPressTriggered = true
            triggerHaptic(30)
            openFanMenu()
        }

        floatView?.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = params.x
                    initialY = params.y
                    initialTouchX = event.rawX
                    initialTouchY = event.rawY
                    isDragging = false
                    longPressTriggered = false
                    mainHandler.postDelayed(longPressRunnable, longPressTimeout)
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val deltaX = (event.rawX - initialTouchX).toInt()
                    val deltaY = (event.rawY - initialTouchY).toInt()
                    if (abs(deltaX) > 12 || abs(deltaY) > 12) {
                        if (!isDragging) {
                            isDragging = true
                            mainHandler.removeCallbacks(longPressRunnable)
                            closeFanMenu()
                            triggerHaptic(12)
                        }
                        val (cx, cy) = clampParams(initialX + deltaX, initialY + deltaY)
                        params.x = cx
                        params.y = cy
                        try {
                            windowManager?.updateViewLayout(floatView, params)
                        } catch (_: Throwable) {}
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    mainHandler.removeCallbacks(longPressRunnable)
                    if (!isDragging && !longPressTriggered) {
                        triggerHaptic(15)
                        showBubble("这就带你回当前对话～", 1500)
                        launchDeepLink("resume")
                    } else if (isDragging) {
                        snapToEdge(params)
                    }
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    mainHandler.removeCallbacks(longPressRunnable)
                    true
                }
                else -> false
            }
        }

        try {
            windowManager?.addView(floatView, params)
            isShowing = true
            lastStartError = null
            syncPetVisibility()
            cool.cnb.dshpalm.AppVisibility.setListener { fg ->
                mainHandler.post {
                    syncPetVisibility(!fg)
                }
            }
            applyState(currentRole, currentState)
        } catch (t: Throwable) {
            isShowing = false
            lastStartError = t.message ?: t.javaClass.simpleName
            stopSelf()
        }
    }

    /** EdgeSnap: 松手后平滑吸附至屏幕最靠近的侧边，同时钳制上下边界 */
    private fun snapToEdge(params: WindowManager.LayoutParams) {
        val displayMetrics = resources.displayMetrics
        val density = displayMetrics.density
        val screenWidth = displayMetrics.widthPixels
        val screenHeight = displayMetrics.heightPixels
        val viewWidth = (floatView?.width ?: (72 * density).toInt()).coerceAtLeast(1)
        val viewHeight = (floatView?.height ?: (72 * density).toInt()).coerceAtLeast(1)
        val minY = (44 * density).toInt()
        val maxY = (screenHeight - viewHeight - (64 * density).toInt()).coerceAtLeast(minY)
        params.y = params.y.coerceIn(minY, maxY)
        val targetX = if (params.x + viewWidth / 2 < screenWidth / 2) {
            16
        } else {
            (screenWidth - viewWidth - 16).coerceAtLeast(16)
        }

        val startX = params.x
        val animator = ValueAnimator.ofInt(startX, targetX)
        animator.duration = 240
        animator.interpolator = DecelerateInterpolator()
        animator.addUpdateListener { anim ->
            params.x = anim.animatedValue as Int
            try {
                windowManager?.updateViewLayout(floatView, params)
            } catch (_: Throwable) {}
        }
        animator.start()
        triggerHaptic(18)
    }

    fun showBubble(text: String, durationMs: Long = 2000) {
        bubbleTextView?.let { tv ->
            tv.text = text
            tv.visibility = View.VISIBLE
            hideBubbleRunnable?.let { mainHandler.removeCallbacks(it) }
            val runnable = Runnable { tv.visibility = View.GONE }
            hideBubbleRunnable = runnable
            mainHandler.postDelayed(runnable, durationMs)
        }
    }

    private fun applyState(role: String, state: String) {
        stopAnimation()
        val loaded = PetPackLoader.load(assets, role)
        pack = loaded
        val animName = loaded?.states?.get(state) ?: state
        val spec = loaded?.animations?.get(animName) ?: loaded?.animations?.get("idle")
        if (spec == null) {
            fallbackStatic(role, state)
            return
        }
        anim = spec
        ensureSheet(role, spec)
        if (sheetBitmap == null) {
            fallbackStatic(role, state)
            return
        }
        frameIndex = 0
        renderFrame()
        scheduleNextFrame()
        showStatusBubble(state)
    }

    private fun ensureSheet(role: String, spec: PetAnimationSpec) {
        if (sheetName == spec.sheet && sheetBitmap != null) return
        val next = try {
            assets.open("pets/$role/${spec.sheet}").use { BitmapFactory.decodeStream(it) }
        } catch (_: Throwable) {
            null
        }
        if (next != null) {
            sheetBitmap?.recycle()
            sheetBitmap = next
            sheetName = spec.sheet
        }
    }

    private fun renderFrame() {
        val sheet = sheetBitmap ?: return
        val a = anim ?: return
        val frame = a.frames.getOrNull(frameIndex) ?: return
        val col = frame.first % a.cols
        val row = frame.first / a.cols
        if ((col + 1) * a.frameW > sheet.width || (row + 1) * a.frameH > sheet.height) return
        val cropped = Bitmap.createBitmap(sheet, col * a.frameW, row * a.frameH, a.frameW, a.frameH)
            .copy(Bitmap.Config.ARGB_8888, false)
        petImageView?.let { iv ->
            val drawable = BitmapDrawable(resources, cropped)
            drawable.paint.isFilterBitmap = false
            drawable.paint.isDither = false
            iv.setImageDrawable(drawable)
        }
    }

    private fun scheduleNextFrame() {
        val a = anim ?: return
        val frame = a.frames.getOrNull(frameIndex) ?: return
        val runnable = Runnable {
            if (anim !== a) return@Runnable
            if (!a.loop && frameIndex >= a.frames.lastIndex) return@Runnable
            frameIndex = (frameIndex + 1) % a.frames.size
            renderFrame()
            scheduleNextFrame()
        }
        frameRunnable = runnable
        mainHandler.postDelayed(runnable, frame.second.toLong().coerceAtLeast(40))
    }

    private fun stopAnimation() {
        frameRunnable?.let { mainHandler.removeCallbacks(it) }
        frameRunnable = null
        anim = null
        frameIndex = 0
    }

    private fun fallbackStatic(role: String, state: String) {
        val resId = when (role) {
            "xiaoji" -> when (state) {
                "coding", "working", "juggling", "sweeping" -> R.drawable.xiaoji_coding
                "done", "waking", "notification" -> R.drawable.xiaoji_done
                "waiting", "attention", "thinking" -> R.drawable.xiaoji_waiting
                else -> R.drawable.xiaoji_sleeping
            }
            "maid" -> when (state) {
                "coding", "working", "juggling", "sweeping" -> R.drawable.maid_coding
                "done", "waking", "notification" -> R.drawable.maid_done
                "waiting", "attention", "thinking" -> R.drawable.maid_waiting
                else -> R.drawable.maid_sleeping
            }
            else -> when (state) {
                "coding", "working", "juggling", "sweeping" -> R.drawable.deepy_coding
                "done", "waking", "notification" -> R.drawable.deepy_done
                "waiting", "attention", "thinking" -> R.drawable.deepy_waiting
                else -> R.drawable.deepy_sleeping
            }
        }
        petImageView?.let { iv ->
            iv.setImageResource(resId)
            val drawable = iv.drawable
            if (drawable is BitmapDrawable) {
                drawable.paint.isFilterBitmap = false
                drawable.paint.isDither = false
            }
        }
    }

    private fun showStatusBubble(state: String) {
        val statusHint = when (currentRole) {
            "deepy" -> when (state) {
                "working", "coding" -> "深潜航行中，正在逐段吐出结果…"
                "juggling" -> "左鳍一单、右鳍一单，双线稳步推进"
                "sweeping" -> "多股洋流同时开跑，全速冲刺！"
                "attention", "waiting" -> "雷达亮黄灯了，等你点头放行"
                "thinking" -> "打开声呐，顺着上下文推演中…"
                "error" -> "遇到暗礁了，回应用看看报错细节"
                "done", "notification" -> "顺利浮出水面，这轮汇报已完成！"
                else -> null
            }
            "maid" -> when (state) {
                "working", "coding" -> "正在认真替你打理这一步，请稍候"
                "juggling" -> "两件事同时在办，都照看得妥妥的"
                "sweeping" -> "多件任务齐头并进，效率全开！"
                "attention", "waiting" -> "有关键授权在等你亲自确认哦"
                "thinking" -> "正在斟酌最稳妥的做法，马上就好"
                "error" -> "好像遇到点小意外，一起回去排查下"
                "done", "notification" -> "完成啦！结果已经整理好放在对话里"
                else -> null
            }
            else -> when (state) {
                "working", "coding" -> "小钳子咔哒推进中，结果马上出炉"
                "juggling" -> "两只钳子左右开弓，双线都不耽误"
                "sweeping" -> "多路并发全速狂飙！全钳满载运转"
                "attention", "waiting" -> "卡在这里等你拍板，不敢擅自点哦"
                "thinking" -> "钳子托腮推演中…先理一理头绪"
                "error" -> "壳撞了个包，点回对话看看具体报错"
                "done", "notification" -> "收钳完工，这轮成果已经放好啦！"
                else -> null
            }
        }
        if (statusHint != null) showBubble(statusHint, 3200)
    }

    override fun onDestroy() {
        super.onDestroy()
        isShowing = false
        suppressedForCapture = false
        if (activeInstance?.get() === this) activeInstance = null
        cool.cnb.dshpalm.AppVisibility.setListener(null)
        stopAnimation()
        closeFanMenu()
        hideBubbleRunnable?.let { mainHandler.removeCallbacks(it) }
        sheetBitmap?.recycle()
        sheetBitmap = null
        if (floatView != null) {
            try {
                windowManager?.removeView(floatView)
            } catch (_: Throwable) {}
            floatView = null
        }
        petLayoutParams = null
    }

    companion object {
        const val EXTRA_ROLE = "extra_role"
        const val EXTRA_STATE = "extra_state"
        const val ACTION_VISIBLE = "cool.cnb.dshpalm.pet.VISIBLE"
        const val EXTRA_VISIBLE = "extra_visible"

        private var activeInstance: WeakReference<FloatPetService>? = null

        var isShowing: Boolean = false
            private set
        var lastStartError: String? = null
            private set
        @Volatile var suppressedForCapture: Boolean = false
            private set
        var currentRole: String = "xiaoji"
        var currentState: String = "sleeping"

        fun setVisible(@Suppress("UNUSED_PARAMETER") context: Context, visible: Boolean) {
            val inst = activeInstance?.get() ?: return
            inst.mainHandler.post {
                inst.syncPetVisibility(visible)
            }
        }

        fun setSuppressedForCapture(@Suppress("UNUSED_PARAMETER") context: Context, suppressed: Boolean) {
            suppressedForCapture = suppressed
            val inst = activeInstance?.get() ?: return
            inst.mainHandler.post {
                inst.syncPetVisibility()
            }
        }

        fun start(context: Context, role: String = "xiaoji", state: String = "sleeping") {
            val intent = Intent(context, FloatPetService::class.java).apply {
                putExtra(EXTRA_ROLE, role)
                putExtra(EXTRA_STATE, state)
            }
            context.startService(intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, FloatPetService::class.java)
            context.stopService(intent)
            isShowing = false
        }
    }
}
