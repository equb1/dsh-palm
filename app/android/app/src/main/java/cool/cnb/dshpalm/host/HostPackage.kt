package cool.cnb.dshpalm.host

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager
import cool.cnb.dshpalm.ui.SeasideShaderViewManager

/** 把 HostModule 与原生动效视图注册进 RN */
class HostPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(HostModule(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
        listOf(SeasideShaderViewManager())
}
