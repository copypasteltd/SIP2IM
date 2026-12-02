package io.voipgw.gateway.ui

import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/** In-memory luminance decoder; no frame bytes or decoded links are logged or stored. */
internal object BindingQrDecoder {
    fun decode(data: ByteArray, width: Int, height: Int): String? {
        if (width <= 0 || height <= 0 || width.toLong() * height > data.size) return null
        return try {
            val source = PlanarYUVLuminanceSource(data, width, height, 0, 0, width, height, false)
            QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text
        } catch (_: Exception) { null }
    }
}
