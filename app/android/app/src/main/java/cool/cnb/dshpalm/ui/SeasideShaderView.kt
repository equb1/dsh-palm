package cool.cnb.dshpalm.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.util.Log
import android.view.Choreographer
import android.view.View

/**
 * 旗舰级 GPU 动效背景视图（碧海晴空 · 流体液态网格 + 浅海日光焦散）。
 *
 * - Android 13+ (API 33+) 使用 AGSL RuntimeShader 单 Pass GPU 渲染：
 *   1. 多极有机流体网格渐变（晴空天青 + 右上晨曦暖光 + 中央瓷白高对比阅读区 + 浅海碧蓝 + 暖金香槟浅沙）；
 *   2. 浅海区域融入双层折射日光焦散（Water Caustics）微光网，无任何 2D 卡通波浪线条；
 *   3. OLED 防断层微颗粒抖动（Anti-banding dither）。
 * - Android 12 及以下降级为平滑多段柔和渐变，保证零崩溃、零额外开销。
 * - 通过 Choreographer 驱动动画，并在不可见/退后台/paused=true 时立即停帧省电。
 */
class SeasideShaderView(context: Context) : View(context) {
    companion object {
        private const val TAG = "DshSeasideShader"

        private const val AGSL_SOURCE = """
            uniform float2 iResolution;
            uniform float iTime;

            float hash12(float2 p) {
                float3 p3 = fract(float3(p.xyx) * 0.1031);
                p3 += dot(p3, p3.yzx + 33.33);
                return fract((p3.x + p3.y) * p3.z);
            }

            // 平滑 2D 流体域扭曲：构造丝滑液态渐变，无周期性机械条纹
            float2 fluidWarp(float2 p, float t) {
                float2 q = float2(
                    sin(p.y * 2.1 + t * 0.35) * 0.16 + cos(p.x * 1.7 - t * 0.24) * 0.12,
                    cos(p.x * 2.3 + t * 0.29) * 0.14 + sin(p.y * 1.9 + t * 0.21) * 0.11
                );
                float2 r = float2(
                    sin((p.y + q.y) * 3.1 - t * 0.27) * 0.08,
                    cos((p.x + q.x) * 2.8 + t * 0.22) * 0.08
                );
                return p + q + r;
            }

            // 双层旋转干涉浅海日光焦散（Organic Water Caustics）
            float causticLayer(float2 uv, float t) {
                float2 p = uv;
                float v = 0.0;
                // 第一组斜向流体波纹干涉
                float2 p1 = float2(p.x * 0.86 - p.y * 0.51, p.x * 0.51 + p.y * 0.86);
                float a = sin(p1.x * 7.5 + sin(p1.y * 4.2 + t * 0.65) * 1.35 + t * 0.45);
                float b = cos(p1.y * 6.8 + cos(p1.x * 3.9 - t * 0.52) * 1.25 - t * 0.38);
                v += pow(clamp(1.0 - abs(a + b) * 0.52, 0.0, 1.0), 3.4);

                // 第二组反旋细纹焦散
                float2 p2 = float2(p.x * 0.64 + p.y * 0.77, -p.x * 0.77 + p.y * 0.64);
                float c = sin(p2.x * 10.2 - cos(p2.y * 5.6 - t * 0.58) * 1.15 - t * 0.42);
                float d = sin(p2.y * 9.4 + sin(p2.x * 5.1 + t * 0.49) * 1.10 + t * 0.34);
                v += 0.65 * pow(clamp(1.0 - abs(c + d) * 0.54, 0.0, 1.0), 3.8);

                return clamp(v * 0.58, 0.0, 1.0);
            }

            half4 main(float2 fragCoord) {
                float2 res = max(iResolution, float2(1.0, 1.0));
                float2 uv = fragCoord / res;
                float aspect = res.x / res.y;
                float2 p = float2((uv.x - 0.5) * aspect, uv.y);

                float t = iTime;
                float2 w = fluidWarp(p, t);

                // 基底：通透瓷白高对比阅读面，确保正文与卡片始终清晰
                float3 porcelain = float3(0.962, 0.985, 0.998);
                float3 skyAzure = float3(0.645, 0.870, 0.988);
                float3 skyMist = float3(0.810, 0.938, 0.996);
                float3 morningGold = float3(1.000, 0.968, 0.875);
                float3 lagoonAqua = float3(0.455, 0.840, 0.945);
                float3 lagoonDeep = float3(0.295, 0.730, 0.905);
                float3 warmSand = float3(0.948, 0.892, 0.785);
                float3 pearlSand = float3(0.916, 0.842, 0.715);

                // 1. 顶部晴空天青流光（柔和延展至状态栏下方，不遮挡标题）
                float2 skyCenter = float2(-0.18 + sin(t * 0.16) * 0.10, -0.04 + cos(t * 0.13) * 0.03);
                float skyField = exp(-dot((w - skyCenter) * float2(1.15, 2.75), (w - skyCenter) * float2(1.15, 2.75)));
                float topWash = smoothstep(0.34, 0.0, uv.y + (w.y - p.y) * 0.18);

                // 2. 右上角漫反射晨曦柔光（无硬边缘圆环）
                float2 sunCenter = float2(0.32 * aspect + cos(t * 0.14) * 0.06, 0.06 + sin(t * 0.11) * 0.03);
                float sunBloom = exp(-dot((p - sunCenter) * float2(1.65, 2.05), (p - sunCenter) * float2(1.65, 2.05)));
                // 极淡斜向水汽晨光束
                float beamCoord = (uv.x * 0.82 + uv.y * 0.45) - 0.74 - sin(t * 0.12) * 0.04;
                float sunRay = exp(-beamCoord * beamCoord * 28.0) * smoothstep(0.66, 0.04, uv.y) * 0.18;

                // 3. 底部左侧至中部的浅海碧蓝液态流场（斜向自然流动，告别生硬水平波浪）
                float2 lagoonCenterA = float2(-0.14 * aspect + sin(t * 0.18) * 0.14, 0.85 + cos(t * 0.15) * 0.04);
                float2 lagoonCenterB = float2(0.22 * aspect + cos(t * 0.14) * 0.12, 0.79 + sin(t * 0.17) * 0.04);
                float lagoonA = exp(-dot((w - lagoonCenterA) * float2(1.35, 3.10), (w - lagoonCenterA) * float2(1.35, 3.10)));
                float lagoonB = exp(-dot((w - lagoonCenterB) * float2(1.55, 3.60), (w - lagoonCenterB) * float2(1.55, 3.60)));
                float lagoonMask = clamp(lagoonA * 0.85 + lagoonB * 0.58, 0.0, 1.0) * smoothstep(0.56, 0.84, uv.y);

                // 4. 底部偏右及底边的暖金香槟浅沙光晕（与碧海无缝融色，无生硬分界线）
                float2 sandCenter = float2(0.18 * aspect - sin(t * 0.13) * 0.11, 1.03 + cos(t * 0.12) * 0.02);
                float sandField = exp(-dot((w - sandCenter) * float2(1.05, 3.30), (w - sandCenter) * float2(1.05, 3.30)));
                float sandEdge = smoothstep(0.83, 1.01, uv.y + (w.x - p.x) * 0.08);
                float sandMask = clamp(sandField * 0.65 + sandEdge * 0.72, 0.0, 1.0);

                // 合成柔和色彩
                float3 col = porcelain;
                col = mix(col, skyMist, clamp(topWash * 0.68, 0.0, 0.75));
                col = mix(col, skyAzure, clamp(skyField * 0.42 + topWash * 0.22, 0.0, 0.52));
                col = mix(col, morningGold, clamp(sunBloom * 0.48 + sunRay, 0.0, 0.58));

                // 浅海双色流动叠层
                float lagoonDepthMix = clamp(0.45 + 0.35 * sin(w.x * 2.4 + t * 0.24), 0.0, 1.0);
                float3 lagoonColor = mix(lagoonAqua, lagoonDeep, lagoonDepthMix * 0.45);
                col = mix(col, lagoonColor, clamp(lagoonMask * 0.62, 0.0, 0.66));

                // 浅海日光焦散：仅在碧海浅滩区域细腻浮现，柔和提亮而不抢眼
                float2 causticUv = float2(p.x * 1.15, (uv.y - 0.68) * 2.25);
                float caustics = causticLayer(causticUv, t * 0.72);
                float causticEnvelope = smoothstep(0.60, 0.80, uv.y) * smoothstep(0.99, 0.82, uv.y);
                col += float3(0.95, 0.99, 1.0) * caustics * causticEnvelope * (0.14 + lagoonMask * 0.16);

                // 暖沙柔和收底（与底部输入框玻璃态自然融合）
                float3 sandColor = mix(warmSand, pearlSand, smoothstep(0.88, 1.0, uv.y));
                col = mix(col, sandColor, clamp(sandMask * 0.68, 0.0, 0.74));

                // 中央阅读保护层：轻轻托亮 0.24 ~ 0.66 区域，保障长文本极致舒适度
                float readingBand = smoothstep(0.14, 0.34, uv.y) * smoothstep(0.76, 0.54, uv.y);
                col = mix(col, porcelain, readingBand * 0.36);

                // OLED 防色带微颗粒抖动
                float dither = (hash12(fragCoord + fract(t) * 37.0) - 0.5) * 0.007;
                col = clamp(col + dither, 0.0, 1.0);

                return half4(col, 1.0);
            }
        """
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var runtimeShader: RuntimeShader? = null
    private var fallbackGradient: LinearGradient? = null
    private var lastFallbackHeight = 0

    private var paused = false
    private var running = false
    private var startFrameNanos = 0L
    private var elapsedSeconds = 0f

    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!running) return
            if (startFrameNanos == 0L) {
                startFrameNanos = frameTimeNanos
            } else {
                val deltaSec = ((frameTimeNanos - startFrameNanos) / 1_000_000_000.0).toFloat()
                // 单调慢速推进，避免超大浮点精度衰减
                elapsedSeconds = (elapsedSeconds + deltaSec.coerceIn(0f, 0.1f)) % 3600f
                startFrameNanos = frameTimeNanos
            }
            invalidate()
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    init {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runtimeShader = runCatching {
                RuntimeShader(AGSL_SOURCE)
            }.onFailure { err ->
                Log.w(TAG, "AGSL RuntimeShader init failed, using gradient fallback: ${err.message}")
            }.getOrNull()
        }
    }

    fun setPaused(value: Boolean) {
        if (paused == value) return
        paused = value
        updateAnimationState()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        updateAnimationState()
    }

    override fun onDetachedFromWindow() {
        stopAnimation()
        super.onDetachedFromWindow()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        updateAnimationState()
    }

    override fun onVisibilityChanged(changedView: View, visibility: Int) {
        super.onVisibilityChanged(changedView, visibility)
        updateAnimationState()
    }

    private fun shouldAnimate(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            runtimeShader != null &&
            !paused &&
            isAttachedToWindow &&
            windowVisibility == VISIBLE &&
            visibility == VISIBLE

    private fun updateAnimationState() {
        if (shouldAnimate()) {
            startAnimation()
        } else {
            stopAnimation()
        }
    }

    private fun startAnimation() {
        if (running) return
        running = true
        startFrameNanos = 0L
        Choreographer.getInstance().postFrameCallback(frameCallback)
    }

    private fun stopAnimation() {
        if (!running) return
        running = false
        startFrameNanos = 0L
        Choreographer.getInstance().removeFrameCallback(frameCallback)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        val shader = runtimeShader
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && shader != null) {
            shader.setFloatUniform("iResolution", w, h)
            shader.setFloatUniform("iTime", elapsedSeconds)
            paint.shader = shader
            canvas.drawRect(0f, 0f, w, h, paint)
            return
        }

        if (fallbackGradient == null || lastFallbackHeight != height) {
            lastFallbackHeight = height
            fallbackGradient = LinearGradient(
                0f,
                0f,
                0f,
                h,
                intArrayOf(
                    0xFFC5EBFE.toInt(),
                    0xFFF5FAFE.toInt(),
                    0xFFF7FCFF.toInt(),
                    0xFFCBEFFD.toInt(),
                    0xFFF2E4C9.toInt(),
                ),
                floatArrayOf(0f, 0.24f, 0.64f, 0.85f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        paint.shader = fallbackGradient
        canvas.drawRect(0f, 0f, w, h, paint)
    }
}
