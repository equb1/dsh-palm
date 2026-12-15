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
 * 旗舰级 GPU 实时动效壁纸视图（碧海晴空 · 透视果冻海 + 日光焦散 + 丁达尔晨光 + 有机海岸漫滩）。
 *
 * - Android 13+ (API 33+) 使用 AGSL RuntimeShader 单 Pass GPU 渲染：
 *   1. 顶部地中海晴空渐变 + 右上动态斜射丁达尔晨光束（Volumetric Sunbeams）；
 *   2. 中部高亮度瓷白晴雾阅读保护带，保障正文、按钮与卡片的高对比度；
 *   3. 下半屏透视景深果冻海（浅海翡翠蓝 -> 清透碧蓝），叠加双层高速折射水底焦散光网（Water Caustics）
 *      与随波轻闪的日光碎粼（Specular Sun Glints），肉眼 1 秒可见清晰、自然的流体动效；
 *   4. 无任何 2D 卡通波浪线条：底部以域扭曲有机海岸潮汐漫滩轻缓呼吸，柔和融进暖金香槟浅沙与湿沙反光；
 *   5. OLED 亚像素防色带微抖动；退后台或不可见时自动解绑 Choreographer 零耗电。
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

            float valueNoise(float2 p) {
                float2 i = floor(p);
                float2 f = fract(p);
                float2 u = f * f * (3.0 - 2.0 * f);
                float a = hash12(i);
                float b = hash12(i + float2(1.0, 0.0));
                float c = hash12(i + float2(0.0, 1.0));
                float d = hash12(i + float2(1.0, 1.0));
                return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
            }

            // 2-octave 平滑流体域扭曲
            float2 fluidWarp(float2 p, float t) {
                float2 q = float2(
                    sin(p.y * 2.4 + t * 0.55) * 0.14 + cos(p.x * 1.9 - t * 0.42) * 0.10,
                    cos(p.x * 2.2 + t * 0.48) * 0.11 + sin(p.y * 2.1 + t * 0.36) * 0.08
                );
                float2 r = float2(
                    sin((p.y + q.y) * 3.6 - t * 0.52) * 0.06,
                    cos((p.x + q.x) * 3.2 + t * 0.44) * 0.06
                );
                return p + q + r;
            }

            // 清晰通透的浅海折射焦散网（120Hz 优化：用快速四次幂替代 pow，避免 SFU 停顿）
            float waterCaustics(float2 uv, float t) {
                float2 p1 = float2(uv.x * 0.85 - uv.y * 0.52, uv.x * 0.52 + uv.y * 0.85);
                float w1 = sin(p1.x * 6.8 + sin(p1.y * 3.9 + t * 1.25) * 1.45 + t * 0.92);
                float w2 = cos(p1.y * 6.2 + cos(p1.x * 3.5 - t * 1.05) * 1.35 - t * 0.78);
                float r1 = clamp(1.0 - abs(w1 + w2) * 0.50, 0.0, 1.0);
                float r1Sq = r1 * r1;
                float c1 = r1Sq * r1Sq;

                float2 p2 = float2(uv.x * 0.60 + uv.y * 0.80, -uv.x * 0.80 + uv.y * 0.60);
                float w3 = sin(p2.x * 9.4 - cos(p2.y * 4.8 - t * 1.15) * 1.25 - t * 0.86);
                float w4 = sin(p2.y * 8.6 + sin(p2.x * 4.4 + t * 0.96) * 1.18 + t * 0.74);
                float r2 = clamp(1.0 - abs(w3 + w4) * 0.52, 0.0, 1.0);
                float r2Sq = r2 * r2;
                float c2 = r2Sq * r2Sq * r2;

                return clamp(c1 * 0.78 + c2 * 0.55, 0.0, 1.0);
            }

            // 海面随波轻闪的细碎日光粼光（Specular Water Sparkles）
            float waterGlints(float2 uv, float t) {
                float2 g1 = uv * float2(13.0, 20.0) + float2(t * 0.65, -t * 0.35);
                float2 g2 = uv * float2(17.0, 24.0) + float2(-t * 0.52, t * 0.42);
                float n1 = valueNoise(g1);
                float n2 = valueNoise(g2);
                float spark = smoothstep(0.68, 0.95, n1 * n2 * 1.55);
                return spark;
            }

            half4 main(float2 fragCoord) {
                float2 res = max(iResolution, float2(1.0, 1.0));
                float2 uv = fragCoord / res;
                float aspect = res.x / res.y;
                float2 p = float2((uv.x - 0.5) * aspect, uv.y);

                float t = iTime;
                float2 w = fluidWarp(p, t);

                // 高级清爽海岸色板（明快通透、拒绝灰暗浑浊）
                float3 porcelain = float3(0.955, 0.984, 1.000);
                float3 skyZenith = float3(0.420, 0.780, 0.985);
                float3 skyMid = float3(0.755, 0.922, 0.996);
                float3 sunGlow = float3(1.000, 0.965, 0.840);
                float3 seaFar = float3(0.165, 0.695, 0.945);
                float3 seaLagoon = float3(0.180, 0.825, 0.920);
                float3 seaShallow = float3(0.560, 0.925, 0.965);
                float3 foamSheen = float3(0.965, 0.995, 1.000);
                float3 drySand = float3(0.960, 0.896, 0.768);
                float3 wetSand = float3(0.875, 0.790, 0.655);

                // ---------- 1. 顶部晴空流光 + 右上动态丁达尔晨光束 ----------
                float topGrad = 1.0 - smoothstep(0.0, 0.38, uv.y + (w.y - p.y) * 0.14);
                float3 col = mix(porcelain, skyMid, clamp(topGrad * 0.88, 0.0, 0.92));
                float zenithGrad = 1.0 - smoothstep(0.0, 0.18, uv.y + sin(p.x * 2.2 + t * 0.42) * 0.03);
                col = mix(col, skyZenith, clamp(zenithGrad * 0.52, 0.0, 0.58));

                // 右上柔和太阳光晕
                float2 sunPos = float2(0.36 * aspect + cos(t * 0.35) * 0.04, 0.04 + sin(t * 0.28) * 0.02);
                float sunHalo = exp(-dot((p - sunPos) * float2(1.45, 1.85), (p - sunPos) * float2(1.45, 1.85)));
                col = mix(col, sunGlow, clamp(sunHalo * 0.56, 0.0, 0.60));

                // 3 条柔和斜向摇曳的丁达尔晨光束（规范 smoothstep 区间，杜绝 Vulkan/Adreno 逆序未定义行为）
                if (uv.y < 0.64) {
                    float rayAngle = uv.x * 0.78 + uv.y * 0.44;
                    float d1 = (rayAngle - 0.64 - sin(t * 0.48) * 0.045) * 7.5;
                    float d2 = (rayAngle - 0.80 - cos(t * 0.38) * 0.040) * 9.5;
                    float d3 = (rayAngle - 0.48 + sin(t * 0.32) * 0.035) * 8.5;
                    float ray1 = exp(-(d1 * d1));
                    float ray2 = exp(-(d2 * d2));
                    float ray3 = exp(-(d3 * d3));
                    float rayFade = (1.0 - smoothstep(0.02, 0.62, uv.y)) * smoothstep(0.0, 0.14, uv.y);
                    float rays = (ray1 * 0.55 + ray2 * 0.42 + ray3 * 0.28) * rayFade;
                    col = mix(col, float3(1.0, 0.992, 0.945), clamp(rays * 0.42, 0.0, 0.45));
                }

                // ---------- 2. 透视果冻海 + 动态折射焦散 + 日光碎粼（仅下半屏执行） ----------
                if (uv.y > 0.42) {
                    float seaStart = 0.54 + (w.y - p.y) * 0.10;
                    float seaEnter = smoothstep(seaStart - 0.09, seaStart + 0.12, uv.y);

                    // 有机呼吸海岸线（约 6.5 秒一次潮汐轻缓漫上又退下，无 2D 卡通正弦边）
                    float tidePhase = sin(t * 0.92);
                    float shoreNoise = (valueNoise(float2(uv.x * 3.2 + t * 0.22, 1.7)) - 0.5) * 0.045
                        + sin(uv.x * 4.5 - t * 0.65) * 0.014;
                    float shoreY = 0.845 + tidePhase * 0.032 + shoreNoise;
                    float shoreMask = 1.0 - smoothstep(shoreY - 0.055, shoreY + 0.055, uv.y);
                    float seaMask = seaEnter * shoreMask;

                    if (seaMask > 0.002) {
                        // 透视深度坐标：越靠近远景越压缩，近岸更舒展
                        float seaDepth = clamp((uv.y - seaStart) / max(shoreY - seaStart, 0.12), 0.0, 1.0);
                        float perspScale = mix(2.25, 1.05, seaDepth);
                        float2 seaUv = float2(
                            (uv.x - 0.5) * aspect * perspScale + sin(t * 0.28) * 0.08,
                            seaDepth * 1.45 - t * 0.14
                        );

                        // 果冻海多层透明度渐变（远海蔚蓝 -> 中景翡翠果冻蓝 -> 近岸清透浅绿）
                        float currentFlow = 0.5 + 0.5 * sin(w.x * 3.1 + uv.y * 4.2 + t * 0.65);
                        float3 waterBase = mix(seaFar, seaLagoon, clamp(seaDepth * 0.85 + currentFlow * 0.22, 0.0, 1.0));
                        waterBase = mix(waterBase, seaShallow, smoothstep(0.62, 1.0, seaDepth) * 0.72);

                        // 在浅海中叠加清晰的日光折射焦散网（高可见度，不漂白）
                        float caustics = waterCaustics(seaUv, t);
                        float causticFade = smoothstep(0.05, 0.35, seaDepth) * (1.0 - smoothstep(0.72, 1.0, seaDepth));
                        waterBase = mix(waterBase, float3(0.84, 0.985, 1.0), clamp(caustics * causticFade * 0.58, 0.0, 0.62));

                        // 海面随波轻闪的细碎日光粼光
                        float glints = waterGlints(seaUv * 1.15, t);
                        waterBase += float3(1.0, 0.99, 0.92) * glints * smoothstep(0.08, 0.50, seaDepth) * 0.36;

                        // 让海水轻盈柔和融入浅色 UI（不抢正文与按钮）
                        float seaOpacity = clamp(seaMask * mix(0.46, 0.74, seaDepth), 0.0, 0.78);
                        col = mix(col, waterBase, seaOpacity);
                    }

                    // ---------- 3. 暖金香槟浅沙 + 退潮湿沙镜面反光 + 珠光水膜边缘 ----------
                    if (uv.y > 0.70) {
                        float sandMask = smoothstep(shoreY - 0.025, shoreY + 0.055, uv.y);
                        float wetBand = smoothstep(shoreY - 0.01, shoreY + 0.045, uv.y)
                            * (1.0 - smoothstep(shoreY + 0.035, shoreY + 0.13, uv.y));
                        float wetStrength = clamp(wetBand * (0.45 + 0.40 * (0.5 - 0.5 * tidePhase)), 0.0, 0.85);
                        float3 sandCol = mix(drySand, wetSand, wetStrength * 0.55);
                        sandCol = mix(sandCol, skyMid, wetStrength * 0.24);
                        col = mix(col, sandCol, clamp(sandMask * 0.86, 0.0, 0.90));

                        // 珠光水膜前沿（极柔雾化潮汐水光，绝非卡通硬白线）
                        float foamDist = (uv.y - shoreY) / 0.018;
                        float foamMist = exp(-(foamDist * foamDist)) * (0.58 + 0.42 * valueNoise(float2(uv.x * 16.0 + t * 0.5, uv.y * 24.0)));
                        col = mix(col, foamSheen, clamp(foamMist * 0.65 * seaEnter, 0.0, 0.68));
                    }
                }

                // ---------- 4. 中央正文阅读保护带（确保对话卡片与文字极致清晰） ----------
                float readingShield = smoothstep(0.14, 0.30, uv.y) * (1.0 - smoothstep(0.42, 0.60, uv.y));
                col = mix(col, porcelain, readingShield * 0.32);

                // OLED 亚像素防色带抖动
                float dither = (hash12(fragCoord + fract(t) * 41.0) - 0.5) * 0.006;
                col = clamp(col + dither, 0.0, 1.0);

                return half4(col, 1.0);
            }
        """
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var runtimeShader: RuntimeShader? = null
    private var fallbackGradient: LinearGradient? = null
    private var lastFallbackHeight = 0
    private var loggedFirstFrame = false

    private var paused = false
    private var running = false
    private var startFrameNanos = 0L
    private var lastDrawFrameNanos = 0L
    private var elapsedSeconds = 0f

    // 缓慢流动的氛围海岸壁纸锁在 ~60fps 更新即可极度顺滑，同时避免 120Hz 列表滚动时与 Android HWUI
    // 局部脏区合成（partial damage rect）产生跨帧时间戳撕裂。
    private val minFrameIntervalNanos = 16_000_000L

    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!running) return
            if (startFrameNanos == 0L) {
                startFrameNanos = frameTimeNanos
                lastDrawFrameNanos = frameTimeNanos
                invalidate()
            } else if (frameTimeNanos - lastDrawFrameNanos >= minFrameIntervalNanos) {
                val deltaSec = ((frameTimeNanos - startFrameNanos) / 1_000_000_000.0).toFloat()
                elapsedSeconds = (elapsedSeconds + deltaSec.coerceIn(0f, 0.1f)) % 3600f
                startFrameNanos = frameTimeNanos
                lastDrawFrameNanos = frameTimeNanos
                invalidate()
            }
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    init {
        // 独立硬件离屏纹理层保证每帧整屏原子合成，彻底消灭 HyperOS/Adreno 局部脏区重绘导致的垂直拼接缝
        setLayerType(LAYER_TYPE_HARDWARE, null)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runtimeShader = runCatching {
                RuntimeShader(AGSL_SOURCE)
            }.onSuccess {
                Log.i(TAG, "AGSL RuntimeShader compiled OK (sdk=${Build.VERSION.SDK_INT})")
            }.onFailure { err ->
                Log.e(TAG, "AGSL RuntimeShader compile failed: ${err.message}", err)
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
        Log.i(TAG, "onAttachedToWindow shaderReady=${runtimeShader != null} paused=$paused")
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
            if (!loggedFirstFrame) {
                loggedFirstFrame = true
                Log.i(TAG, "onDraw first AGSL GPU frame ${width}x${height}")
            }
            shader.setFloatUniform("iResolution", w, h)
            shader.setFloatUniform("iTime", elapsedSeconds)
            // 先解绑再重绑 shader 引用，确保 Skia/HWUI DisplayList 每帧都识别到 uniform 变更并完整重绘
            paint.shader = null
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
                    0xFF9ADAFD.toInt(),
                    0xFFF4FAFF.toInt(),
                    0xFFF5FBFF.toInt(),
                    0xFF6CD9F2.toInt(),
                    0xFFF1DEC0.toInt(),
                ),
                floatArrayOf(0f, 0.28f, 0.56f, 0.80f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        paint.shader = fallbackGradient
        canvas.drawRect(0f, 0f, w, h, paint)
    }
}
