package io.voipgw.gateway

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import io.voipgw.gateway.ui.BindingLink
import io.voipgw.gateway.ui.BindingQrDecoder
import org.junit.Assert.*
import org.junit.Test

class BindingQrDecoderTest {
    private fun qr(text: String): ByteArray {
        val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 360, 360)
        return ByteArray(360 * 360) { if (matrix[it % 360, it / 360]) 0 else 0xff.toByte() }
    }
    @Test fun scansAndPrefillsOnlySupportedBindingLinks() {
        val text = "voipgw://bind?host=127.0.0.1&port=41791&code=482917"
        val decoded = BindingQrDecoder.decode(qr(text), 360, 360)
        assertEquals(text, decoded)
        val draft = BindingLink.parse(decoded)!!
        assertEquals("http://127.0.0.1:41791", draft.origin)
        assertEquals("482917", draft.code)
        val unrelated = BindingQrDecoder.decode(qr("https://example.org"), 360, 360)
        assertNotNull(unrelated)
        assertNull(BindingLink.parse(unrelated))
    }
    @Test fun rotatedCameraFramesAndInvalidSizesAreHandled() {
        val text = "voipgw://bind?host=127.0.0.1&port=41791&code=482917"
        val original = qr(text)
        val rotated = ByteArray(original.size)
        for (y in 0 until 360) for (x in 0 until 360) rotated[x * 360 + (359 - y)] = original[y * 360 + x]
        assertEquals(text, BindingQrDecoder.decode(rotated, 360, 360))
        assertNull(BindingQrDecoder.decode(ByteArray(3), 360, 360))
        assertNull(BindingQrDecoder.decode(ByteArray(0), 0, 0))
    }
}
