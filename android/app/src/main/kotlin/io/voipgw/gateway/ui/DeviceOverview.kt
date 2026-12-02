package io.voipgw.gateway.ui

import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.TimeZone
import java.util.concurrent.TimeUnit

internal class OverviewSms(val peer: String, val incoming: Boolean, val preview: String, val at: Long)
internal class OverviewCall(val peer: String?, val kind: String, val platform: String?, val state: String,
                            val startedAt: Long, val answeredAt: Long?, val endedAt: Long?)
internal class DeviceOverview(val deviceName: String, val smsIn: Int, val smsOut: Int, val calls: Int,
                              val sms: List<OverviewSms>, val recentCalls: List<OverviewCall>)

/**
 * Reads this device's name, today's counts and recent records from GET /api/device/overview with the
 * bound device credential. Display only: nothing is stored on the phone, and failures leave values unknown.
 */
internal object DeviceOverviewClient {
    private val client by lazy {
        OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(8, TimeUnit.SECONDS).callTimeout(15, TimeUnit.SECONDS).retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false).build()
    }

    fun request(origin: String, token: String): Call {
        val tz = TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000
        val request = Request.Builder().url(origin.trimEnd('/') + "/api/device/overview?tz=" + tz)
            .header("Authorization", "Bearer $token").header("Cache-Control", "no-store").build()
        return client.newCall(request)
    }

    fun fetch(call: Call): DeviceOverview? = try {
        call.execute().use { response ->
            val body = response.body()
            if (!response.isSuccessful || body == null || body.contentLength() > 131_072L) null else {
                // Bound the body even when a proxy sends no Content-Length.
                val bytes = body.byteStream().use { stream ->
                    val out = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(4096)
                    while (out.size() <= 131_072) {
                        val n = stream.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                    }
                    if (out.size() > 131_072) null else out.toByteArray()
                }
                bytes?.let { parse(String(it, Charsets.UTF_8)) }
            }
        }
    } catch (_: Exception) { null }

    fun parse(body: String): DeviceOverview? = try {
        val data = JSONObject(body).getJSONObject("data")
        val today = data.getJSONObject("today")
        val sms = data.getJSONArray("sms")
        val calls = data.getJSONArray("calls")
        require(sms.length() <= 20 && calls.length() <= 20)
        fun count(key: String): Int {
            val value = today.get(key)
            require(value is Number && value.toDouble().isFinite() && value.toDouble() >= 0 && value.toDouble() <= Int.MAX_VALUE && value.toDouble() % 1 == 0.0)
            return value.toInt()
        }
        fun at(o: JSONObject, key: String): Long {
            val value = o.get(key)
            require(value is Number && value.toDouble().isFinite() && value.toDouble() >= 0 && value.toDouble() <= 8_640_000_000_000_000.0 && value.toDouble() % 1 == 0.0)
            return value.toLong()
        }
        fun text(o: JSONObject, key: String, max: Int): String {
            val value = o.get(key)
            require(value is String && value.length <= max)
            return value
        }
        DeviceOverview(
            deviceName = text(data, "deviceName", 128),
            smsIn = count("smsIn"), smsOut = count("smsOut"), calls = count("calls"),
            sms = (0 until sms.length()).map { i ->
                val o = sms.getJSONObject(i)
                val direction = text(o, "direction", 3)
                require(direction == "in" || direction == "out")
                OverviewSms(text(o, "peer", 128), direction == "in", text(o, "preview", 160), at(o, "occurredAt"))
            },
            recentCalls = (0 until calls.length()).map { i ->
                val o = calls.getJSONObject(i)
                fun optionalAt(key: String) = if (o.isNull(key)) null else at(o, key)
                OverviewCall(if (o.isNull("peer")) null else text(o, "peer", 128), text(o, "kind", 40),
                    if (o.isNull("platform")) null else text(o, "platform", 32), text(o, "state", 40),
                    at(o, "startedAt"), optionalAt("answeredAt"), optionalAt("endedAt"))
            },
        )
    } catch (_: Exception) { null }
}

/** Small pure formatting helpers shared by the screens (unit-tested). */
internal object UiFormat {
    /** mm:ss for calls shorter than an hour, h:mm:ss otherwise; null when the call never connected or has not ended. */
    fun duration(answeredAt: Long?, endedAt: Long?): String? {
        if (answeredAt == null || endedAt == null || endedAt < answeredAt) return null
        val s = (endedAt - answeredAt) / 1000
        return if (s >= 3600) String.format(java.util.Locale.ROOT, "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60)
        else String.format(java.util.Locale.ROOT, "%02d:%02d", s / 60, s % 60)
    }

    /** Whole seconds since [at], or null when unknown or in the future by more than a minute (clock change). */
    fun secondsAgo(at: Long, now: Long): Long? {
        if (at <= 0L) return null
        val d = (now - at) / 1000
        return if (d < -60) null else maxOf(0L, d)
    }

    /** Host part of an http(s) origin for display ("http://h:1/" -> "h:1"). */
    fun host(origin: String?): String? = origin?.substringAfter("://")?.trimEnd('/')?.takeIf { it.isNotEmpty() }

    /** Outgoing call kinds started from the console, a platform or SIP; platform_in is a cellular inbound call. */
    fun incoming(kind: String) = kind == "platform_in"

    /** Groups numbers for reading: +86 138 0013 8000; other formats are returned unchanged. */
    fun phone(value: String): String {
        val cn = Regex("^\\+86(1\\d{2})(\\d{4})(\\d{4})$").find(value)
        if (cn != null) return "+86 " + cn.groupValues.drop(1).joinToString(" ")
        val local = Regex("^(1\\d{2})(\\d{4})(\\d{4})$").find(value)
        if (local != null) return local.groupValues.drop(1).joinToString(" ")
        return value
    }

    /** Checks summary: counted items that are OK, need attention, and the counted total. */
    fun summary(states: List<Semantic>): Triple<Int, Int, Int> {
        val ok = states.count { it == Semantic.OK }
        val attention = states.count { it == Semantic.WARN || it == Semantic.ERR }
        return Triple(ok, attention, states.size)
    }
}
