# 《碧海晴空（seaside）》动态海岸主题专项技术与视觉文档

> **状态**：已正式实装并经真机视觉验证（`0.2.19` 上线 V4 AGSL 着色器，`0.2.21` 修复 Metro `.native.ts` 解析与 Bridgeless Fabric 门控，`0.2.22` 完成 120Hz `< 2ms` GPU 性能精调）  
> **关联文档**：[TECHNICAL](TECHNICAL.md) · [PITFALLS](PITFALLS.md)（`I40`）· [ROADMAP](ROADMAP.md)

---

## 一、演进背景与架构选型

《碧海晴空》经历了四轮真机迭代：
- **V1–V3（SVG 贝塞尔浪条 / 水彩水幕）**：在低端机和 Web 上可用，但在高分屏手机上容易显出 2D 矢量线条感，层次偏轻。
- **V4（Android 13+ AGSL `RuntimeShader` 单 Pass GPU 动效壁纸，当前旗舰实现）**：对标现代移动端旗舰动态壁纸架构，彻底移除 2D 正弦波浪轮廓线，用 Skia AGSL 片元着色器在一帧单次 `canvas.drawRect` 内实时合成晴空、丁达尔晨光、透视果冻海、浅海折射焦散网与有机潮汐漫滩。
- **Android 12 及 Web 优雅降级**：[ThemeBackdrop.tsx](file:///d:/dsh-palm/app/src/ui/components/ThemeBackdrop.tsx) 同步移除 2D 卡通波浪线，改用多层无硬边径向流光渐变 + `useNativeDriver: true` 慢呼吸漂移。

---

## 二、AGSL 单 Pass 渲染管线（`SeasideShaderView.kt`）

原生视图 `DshSeasideShaderView` 定义在 [SeasideShaderView.kt](file:///d:/dsh-palm/app/android/app/src/main/java/cool/cnb/dshpalm/ui/SeasideShaderView.kt)，通过 [SeasideShaderViewManager.kt](file:///d:/dsh-palm/app/android/app/src/main/java/cool/cnb/dshpalm/ui/SeasideShaderViewManager.kt) 与 `HostPackage` 注册到 React Native。

1. **顶部地中海晴空 + 右上丁达尔晨光束（`uv.y < 0.64`）**：
   - `fluidWarp` 2-octave 域扭曲驱动晴空柔光；
   - 右上柔和太阳光晕 + 3 条缓慢摇曳的斜射丁达尔晨光束（使用平方指数 `exp(-(d * d))` 替代 `pow`）。
2. **中部瓷白晴雾阅读保护带（`uv.y ∈ [0.14, 0.60]`）**：
   - 混入高明度瓷白 `#F4FAFF`，配合 [presets.ts](file:///d:/dsh-palm/app/src/ui/theme/presets.ts) 的高不透明度磨砂卡片（`rgba(255,255,255,0.90)`），保证长文、代码块与按钮对比度始终 `> 10:1`（由单元测试 `contrastRatio` 守护）。
   - 会话页 [ChatScreen.tsx](file:///d:/dsh-palm/app/src/ui/ChatScreen.tsx) 顶栏从 `top: 0` 通铺且未滚动时透明，骨架屏底色设为透明海雾，避免出现水平色差割裂。
3. **下半屏透视果冻海 + 双层折射焦散 + 日光碎粼（`uv.y > 0.42`）**：
   - 远海蔚蓝 (`#2AB1F1`) → 翡翠果冻蓝 (`#2ED2EB`) → 近岸清透浅绿 (`#8FEBF6`) 透视景深缩放；
   - `waterCaustics` 双层旋转干涉焦散光网 + `waterGlints` 细碎日光粼光；
   - 约 6.5 秒一次潮汐周期的域扭曲有机海岸线，无硬白描边。
4. **暖金香槟浅沙 + 湿沙反光 + 珠光水膜（`uv.y > 0.70`）**：
   - 潮汐退去时露出温润湿沙层并反射微弱天青光，前沿为极柔雾化珠光水膜。
5. **OLED 亚像素防断层抖动**：片元末段叠加 `±0.003` 伪随机抖动消除 8-bit 屏幕渐变色带。

---

## 三、120Hz 高刷优化与省电策略（`0.2.22`）

- **屏幕分区早退（Spatial Branch Pruning）**：`uv.y < 0.64` 才执行丁达尔光束计算，`uv.y > 0.42` 且 `seaMask > 0.002` 才执行 `waterCaustics` / `waterGlints`，`uv.y > 0.70` 才计算沙滩与湿沙，减少全屏 >50% 无效片元算力。
- **零 `pow()` 停顿**：焦散与光束统一改用乘法平方/四次幂（`rSq * rSq`），避免移动 GPU 特殊函数单元（SFU）阻塞，单帧 GPU 渲染时间压低至 `< 2ms`，稳跑 120Hz（8.33ms 帧预算）。
- **零后台耗电**：使用 `Choreographer.FrameCallback` 驱动，在 `paused = true`（`AppState !== 'active'`）、脱离窗口或视图不可见时立刻 `removeFrameCallback` 停帧。

---

## 四、React Native Bridgeless / Metro 接入铁律（防回退）

1. **禁止 `.ts` 配 `.native.tsx`**：Metro 解析扩展名顺序为 `.ts` 先于 `.tsx`，同名 `.ts` 会吞掉 `.native.tsx` 导致真机打进 Web 降级空桩。必须成对使用 [SeasideShaderView.ts](file:///d:/dsh-palm/app/src/ui/components/SeasideShaderView.ts) 与 [SeasideShaderView.native.ts](file:///d:/dsh-palm/app/src/ui/components/SeasideShaderView.native.ts)（受 `test/seaside-backdrop.test.ts` 回归测试保护）。
2. **Bridgeless Fabric 能力检测**：RN 0.88 Bridgeless 模式下 `UIManager.getViewManagerConfig('DshSeasideShaderView')` 可能返回 `null`，应以 `Platform.OS === 'android' && Platform.Version >= 33 && Boolean(NativeModules.DshPalmHost)` 作为原生视图挂载判定条件。
