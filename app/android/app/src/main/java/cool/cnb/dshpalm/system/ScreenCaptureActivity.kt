package cool.cnb.dshpalm.system

import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Bundle

/**
 * 透明无感知授权跳转页：发起 MediaProjection 授权弹窗，
 * 仅在拿到 RESULT_OK 后立即移交 ScreenCaptureService 截 1 帧，不残留历史任务栈。
 */
class ScreenCaptureActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        FloatPetService.setSuppressedForCapture(this, true)
        val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
        if (mgr == null) {
            FloatPetService.setSuppressedForCapture(this, false)
            finish()
            return
        }
        @Suppress("DEPRECATION")
        startActivityForResult(mgr.createScreenCaptureIntent(), REQ_CAPTURE)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_CAPTURE && resultCode == RESULT_OK && data != null) {
            ScreenCaptureService.start(applicationContext, resultCode, data)
        } else {
            FloatPetService.setSuppressedForCapture(this, false)
        }
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    companion object {
        private const val REQ_CAPTURE = 4801
    }
}
