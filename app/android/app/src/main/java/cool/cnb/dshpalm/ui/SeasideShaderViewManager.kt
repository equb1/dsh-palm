package cool.cnb.dshpalm.ui

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

/** 把 SeasideShaderView 暴露给 React Native（Android 13+ AGSL 动态液态海岸壁纸）。 */
class SeasideShaderViewManager : SimpleViewManager<SeasideShaderView>() {
    override fun getName(): String = "DshSeasideShaderView"

    override fun createViewInstance(reactContext: ThemedReactContext): SeasideShaderView =
        SeasideShaderView(reactContext)

    @ReactProp(name = "paused", defaultBoolean = false)
    fun setPaused(view: SeasideShaderView, paused: Boolean) {
        view.setPaused(paused)
    }
}
