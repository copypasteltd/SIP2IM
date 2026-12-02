package io.voipgw.gateway.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.Camera
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import io.voipgw.gateway.R
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * In-app scanner for the console's binding QR code. Only a valid voipgw://bind link is returned; the main screen
 * still prefills and asks for confirmation as with any binding link. Frames are decoded in memory and never stored.
 */
@Suppress("DEPRECATION") // android.hardware.Camera is the only camera API available from API 19.
class ScanActivity : Activity(), SurfaceHolder.Callback, Camera.PreviewCallback {
    private var camera: Camera? = null
    private var surface: SurfaceView? = null
    private var previewWidth = 0
    private var previewHeight = 0
    private var resumed = false
    private var captureEpoch = 0
    private var permissionRequested = false
    private val decoding = AtomicBoolean(false)
    private val done = AtomicBoolean(false)
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    private lateinit var frame: FrameLayout
    private lateinit var message: TextView
    private lateinit var ui: Ui

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(localizedContext(newBase, resolveActivityLocale(newBase)))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val palette = Palette.resolve(this)
        setTheme(android.R.style.Theme_DeviceDefault_NoActionBar)
        super.onCreate(savedInstanceState)
        ui = Ui(this, palette)
        if (Build.VERSION.SDK_INT >= 21) window.statusBarColor = Color.BLACK
        frame = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        val finder = Viewfinder(this, palette.accent).apply { frameFraction = 0.68f }
        frame.addView(finder, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        message = ui.text(15f, Color.WHITE).apply { setText(R.string.scan_hint); gravity = Gravity.CENTER; setPadding(ui.dp(24f), 0, ui.dp(24f), 0) }
        val cancel = ui.secondary().apply { setText(android.R.string.cancel); setOnClickListener { finishWith(null) } }
        frame.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(ui.dp(24f), ui.dp(48f), ui.dp(24f), ui.dp(32f))
            addView(ui.text(20f, Color.WHITE, bold = true).apply { setText(R.string.scan_title); gravity = Gravity.CENTER })
            addView(View(this@ScanActivity), LinearLayout.LayoutParams(1, 0, 1f))
            addView(message)
            addView(cancel)
        }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(frame)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            if (!permissionRequested) {
                permissionRequested = true
                requestPermissions(arrayOf(Manifest.permission.CAMERA), REQUEST_CAMERA)
            } else message.setText(R.string.scan_camera_denied)
            return
        }
        frame.post { startCamera() }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_CAMERA) return
        if (grantResults.firstOrNull() != PackageManager.PERMISSION_GRANTED) message.setText(R.string.scan_camera_denied)
        else frame.post { if (resumed) startCamera() }
    }

    override fun onPause() {
        resumed = false
        captureEpoch++
        stopCamera()
        super.onPause()
    }

    override fun onDestroy() {
        stopCamera()
        main.removeCallbacksAndMessages(null)
        worker.shutdownNow()
        super.onDestroy()
    }

    private fun startCamera() {
        if (camera != null || isFinishing || isDestroyed || !resumed || frame.width <= 0 || frame.height <= 0) return
        val opened = try { Camera.open() } catch (_: RuntimeException) { null }
        if (opened == null) { message.setText(R.string.scan_camera_unavailable); return }
        try {
            val params = opened.parameters
            params.previewFormat = android.graphics.ImageFormat.NV21
            val size = params.supportedPreviewSizes.minByOrNull { Math.abs(it.width * it.height - 1280 * 720) }
            if (size != null) { params.setPreviewSize(size.width, size.height); previewWidth = size.width; previewHeight = size.height }
            else { previewWidth = params.previewSize.width; previewHeight = params.previewSize.height }
            val focus = params.supportedFocusModes.orEmpty()
            when {
                Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE in focus -> params.focusMode = Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE
                Camera.Parameters.FOCUS_MODE_AUTO in focus -> params.focusMode = Camera.Parameters.FOCUS_MODE_AUTO
            }
            opened.parameters = params
            opened.setDisplayOrientation(displayRotation())
        } catch (_: RuntimeException) { /* keep the camera defaults */ }
        try {
            val actual = opened.parameters.previewSize
            previewWidth = actual.width
            previewHeight = actual.height
        } catch (_: RuntimeException) { opened.release(); message.setText(R.string.scan_camera_unavailable); return }
        if (previewWidth <= 0 || previewHeight <= 0) { opened.release(); return }
        captureEpoch++
        camera = opened
        // Centre-crop the preview so the image keeps its aspect ratio.
        val rotated = displayRotation() % 180 != 0
        val pw = if (rotated) previewHeight else previewWidth
        val ph = if (rotated) previewWidth else previewHeight
        val scale = maxOf(frame.width / pw.toFloat(), frame.height / ph.toFloat())
        val view = SurfaceView(this)
        @Suppress("DEPRECATION") view.holder.setType(SurfaceHolder.SURFACE_TYPE_PUSH_BUFFERS)
        view.holder.addCallback(this)
        surface = view
        frame.addView(view, 0, FrameLayout.LayoutParams((pw * scale).toInt(), (ph * scale).toInt(), Gravity.CENTER))
    }

    private fun displayRotation(): Int {
        val info = Camera.CameraInfo()
        Camera.getCameraInfo(0, info)
        val degrees = when (windowManager.defaultDisplay.rotation) { Surface.ROTATION_90 -> 90; Surface.ROTATION_180 -> 180; Surface.ROTATION_270 -> 270; else -> 0 }
        return (info.orientation - degrees + 360) % 360
    }

    private fun stopCamera() {
        camera?.let {
            try { it.setPreviewCallback(null); it.stopPreview() } catch (_: RuntimeException) { }
            try { it.release() } catch (_: RuntimeException) { }
        }
        camera = null
        surface?.let { frame.removeView(it) }
        surface = null
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        val cam = camera ?: return
        try {
            cam.setPreviewDisplay(holder)
            cam.setPreviewCallback(this)
            cam.startPreview()
        } catch (_: Exception) { message.setText(R.string.scan_camera_unavailable) }
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
    override fun surfaceDestroyed(holder: SurfaceHolder) = Unit

    override fun onPreviewFrame(data: ByteArray?, cam: Camera?) {
        if (data == null || cam !== camera || !resumed || done.get() || !decoding.compareAndSet(false, true)) return
        val epoch = captureEpoch
        val w = previewWidth; val h = previewHeight
        val copy = data.copyOf()
        try {
            worker.execute {
                val text = BindingQrDecoder.decode(copy, w, h)
                decoding.set(false)
                if (text != null) main.post { if (resumed && epoch == captureEpoch) onDecoded(text) }
            }
        } catch (_: RuntimeException) { decoding.set(false) }
    }

    private fun onDecoded(text: String) {
        if (done.get() || isFinishing || isDestroyed || !resumed) return
        if (BindingLink.parse(text) == null) { message.setText(R.string.scan_not_binding); return }
        finishWith(text)
    }

    private fun finishWith(text: String?) {
        if (!done.compareAndSet(false, true)) return
        if (text != null) setResult(RESULT_OK, Intent().putExtra(EXTRA_TEXT, text)) else setResult(RESULT_CANCELED)
        finish()
    }

    companion object {
        const val EXTRA_TEXT = "text"
        private const val REQUEST_CAMERA = 201
    }
}
