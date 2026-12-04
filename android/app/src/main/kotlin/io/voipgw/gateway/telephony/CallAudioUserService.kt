package io.voipgw.gateway.telephony

import android.annotation.SuppressLint
import android.annotation.TargetApi
import android.content.AttributionSource
import android.content.Context
import android.content.ContextWrapper
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.os.Binder
import android.os.Parcel
import android.os.Process
import android.os.SystemClock
import io.voipgw.gateway.platform.ServiceSmsAccess
import io.voipgw.gateway.platform.ServiceSmsPermission
import java.util.ArrayDeque
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/**
 * Runs inside the Shizuku shell process (uid 2000). Holds only the privileged pieces:
 * one-time Telecom/appops setup and the call audio tap that streams PCM to Core's
 * /ws/media device leg. Nothing is logged or stored (D08).
 */
@TargetApi(33)
class CallAudioUserService(private val base: Context?) : Binder() {
    constructor() : this(null)

    private var bridge: AudioBridge? = null
    @Volatile private var serviceSmsRepair = ServiceSmsPermission.Repair.UNOBSERVED

    private inline fun <T> shellIdentity(read: () -> T): T {
        val identity = Binder.clearCallingIdentity()
        return try { read() } finally { Binder.restoreCallingIdentity(identity) }
    }

    private fun exactTarget(pkg: String, uid: Int, caller: Int): Boolean = shellIdentity {
        if (pkg != (base?.packageName ?: "io.voipgw.gateway") || uid != caller || uid < 10_000) return@shellIdentity false
        ServiceSmsAccess.matchesPackage(uid, pkg)
    }

    private fun effectiveServiceSms(pkg: String, uid: Int): ServiceSmsPermission.State = shellIdentity {
        val op = ServiceSmsAccess.verifiedMiuiOp() ?: return@shellIdentity ServiceSmsPermission.State.UNOBSERVED
        val local = base?.let { ServiceSmsAccess.effective(it, op, uid, pkg) } ?: ServiceSmsPermission.State.UNOBSERVED
        if (local == ServiceSmsPermission.State.UNOBSERVED) ServiceSmsAccess.effectiveFromBinder(op, uid, pkg) else local
    }

    private fun readServiceSms(pkg: String, uid: Int, caller: Int): ServiceSmsPermission.Readback {
        if (!exactTarget(pkg, uid, caller)) return ServiceSmsPermission.Readback()
        // Fresh effective read, never the last setup ACK or an old successful SMS.
        return ServiceSmsPermission.Readback(effectiveServiceSms(pkg, uid), serviceSmsRepair)
    }

    private fun repairServiceSms(pkg: String, uid: Int) {
        // Optional SMS observation does not change the call / outbound setup result.
        serviceSmsRepair = try { shellIdentity {
            val op = ServiceSmsAccess.verifiedMiuiOp()
            ServiceSmsPermission.repair(op,
                readEffective = { effectiveServiceSms(pkg, uid) },
                readPackage = { ServiceSmsPermission.shellMode(output("appops", "get", pkg, "10018")) },
                readUid = { ServiceSmsPermission.shellMode(output("appops", "get", "--uid", pkg, "10018"), uidScope = true) },
                allowPackage = { run("appops", "set", pkg, "10018", "allow") },
                allowUid = { run("appops", "set", "--uid", pkg, "10018", "allow") },
            ).repair
        } } catch (_: RuntimeException) { ServiceSmsPermission.Repair.UNOBSERVED }
          catch (_: LinkageError) { ServiceSmsPermission.Repair.UNOBSERVED }
    }

    override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
        when (code) {
            SETUP -> {
                data.enforceInterface(DESCRIPTOR)
                val caller = Binder.getCallingUid()
                val pkg = data.readString().orEmpty()
                watch(data.readInt())
                val uid = data.readInt()
                val ok = setup(pkg)
                // Service SMS is optional and cannot change the legacy call/outbound setup result.
                val repairTarget = ServiceSmsPermission.repairTarget(pkg, uid, caller, exactTarget(pkg, uid, caller))
                if (repairTarget != null) repairServiceSms(repairTarget.pkg, repairTarget.uid)
                keepSetUp(pkg, repairTarget)
                reply?.writeNoException(); reply?.writeInt(if (ok) 1 else 0)
                return true
            }
            READ_SERVICE_SMS -> {
                data.enforceInterface(DESCRIPTOR)
                val caller = Binder.getCallingUid()
                val pkg = data.readString().orEmpty()
                val uid = data.readInt()
                val state = readServiceSms(pkg, uid, caller)
                reply?.writeNoException()
                reply?.writeInt(state.state.ordinal)
                reply?.writeInt(state.repair.ordinal)
                return true
            }
            START -> {
                data.enforceInterface(DESCRIPTOR)
                val url = data.readString().orEmpty(); val token = data.readString().orEmpty()
                val ok = synchronized(this) {
                    bridge?.stop()
                    bridge = AudioBridge(base, url, token).takeIf { it.start() }
                    bridge != null
                }
                reply?.writeNoException(); reply?.writeInt(if (ok) 1 else 0)
                return true
            }
            STOP -> {
                data.enforceInterface(DESCRIPTOR)
                synchronized(this) { bridge?.stop(); bridge = null }
                reply?.writeNoException()
                return true
            }
            SEND_SMS -> {
                data.enforceInterface(DESCRIPTOR)
                val subId = data.readInt()
                val to = data.readString().orEmpty()
                val parts = data.createStringArrayList() ?: arrayListOf()
                val sent = data.createTypedArrayList(android.app.PendingIntent.CREATOR) ?: arrayListOf()
                val delivery = if (data.readInt() == 1) data.createTypedArrayList(android.app.PendingIntent.CREATOR) else null
                reply?.writeNoException(); reply?.writeInt(sendSms(subId, to, parts, sent, delivery))
                return true
            }
            DESTROY -> {
                synchronized(this) { bridge?.stop(); bridge = null }
                exitProcess(0)
            }
        }
        return super.onTransact(code, data, reply, flags)
    }

    @Volatile private var watched = 0
    @Volatile private var repairing = false

    /** Check every five minutes while the app runs; repair only what is actually missing. */
    private fun keepSetUp(pkg: String, repairTarget: ServiceSmsPermission.RepairTarget?) {
        if (repairing) return
        repairing = true
        Thread({
            while (true) {
                try { Thread.sleep(5 * 60_000L) } catch (_: InterruptedException) { return@Thread }
                setup(pkg)
                // Capture only the initially verified Binder caller, never re-authorize a rejected request.
                repairTarget?.takeIf { exactTarget(it.pkg, it.uid, it.uid) }?.let { repairServiceSms(it.pkg, it.uid) }
            }
        }, "keep-setup").apply { isDaemon = true; start() }
    }

    /** Exit when the gateway app process is gone, so replaced app versions leave no shell process behind. */
    private fun watch(pid: Int) {
        if (pid <= 0 || watched == pid) return
        val start = watched == 0
        watched = pid
        if (!start) return
        Thread({
            while (true) {
                Thread.sleep(5000)
                if (!java.io.File("/proc/" + watched).exists()) {
                    synchronized(this) { bridge?.stop(); bridge = null }
                    exitProcess(0)
                }
            }
        }, "client-watch").apply { isDaemon = true; start() }
    }

    private fun run(vararg command: String): Boolean = try {
        val process = ProcessBuilder(*command).redirectErrorStream(true).start()
        process.inputStream.use { it.readBytes() }
        process.waitFor(10, TimeUnit.SECONDS) && process.exitValue() == 0
    } catch (_: Exception) { false }

    private fun output(vararg command: String): String? = try {
        val process = ProcessBuilder(*command).redirectErrorStream(true).start()
        val text = process.inputStream.use { String(it.readBytes()) }
        if (process.waitFor(10, TimeUnit.SECONDS) && process.exitValue() == 0) text else null
    } catch (_: Exception) { null }

    /**
     * Companion InCallService prerequisites and runtime permissions (all shell-grantable).
     * Each item is read first and changed only when it is missing, so a healthy state is never
     * touched (in particular the companion override is not cycled during an active call).
     * Returns true when every item is in place after this pass.
     */
    private fun setup(pkg: String): Boolean {
        if (!pkg.matches(Regex("[a-zA-Z0-9_.]{1,100}"))) return false
        var ok = true
        // MIUI can silently revoke SMS permissions (seen 2026-11-30: RECEIVE_SMS dropped, inbound SMS lost).
        val packageState = output("dumpsys", "package", pkg)
        for (permission in RUNTIME_PERMISSIONS) {
            val name = "android.permission.$permission"
            if (packageState?.contains("$name: granted=true") == true) continue
            ok = run("pm", "grant", pkg, name) && ok
        }
        // MIUI resets SMS app-ops to "ignore" on install even when the runtime permission is granted.
        for (op in APP_OPS) {
            val modes = (output("appops", "get", pkg, op) ?: "") + (output("appops", "get", "--uid", pkg, op) ?: "")
            // SMS ops only need fixing when explicitly blocked; MANAGE_ONGOING_CALLS must be explicitly allowed.
            val missing = if (op == "MANAGE_ONGOING_CALLS") !modes.contains("$op: allow")
                else Regex("$op: (ignore|deny|errored)").containsMatchIn(modes)
            if (!missing) continue
            ok = run("appops", "set", "--uid", pkg, op, "allow") && run("appops", "set", pkg, op, "allow") && ok
        }
        // MIUI op 10032 ("read SIM info") hides every active subscription from the app when set to
        // ignore, so the gateway reports no SIM and cannot send SMS (seen 2026-12-01). Other ROMs lack it.
        val simInfo = output("appops", "get", pkg, MIUI_READ_SIM_OP) ?: ""
        if (Regex("MIUIOP\\($MIUI_READ_SIM_OP\\): (ignore|deny)").containsMatchIn(simInfo)) ok = run("appops", "set", pkg, MIUI_READ_SIM_OP, "allow") && ok
        if (output("cmd", "deviceidle", "whitelist")?.contains(",$pkg,") != true) run("cmd", "deviceidle", "whitelist", "+$pkg")
        // The companion override is an in-memory Telecom list (lost when Telecom restarts); add it only when absent.
        val telecom = output("dumpsys", "telecom") ?: ""
        if (!Regex("DefaultCallCompanionApps: \\(override[^)]*\\b" + Regex.escape(pkg) + "\\b").containsMatchIn(telecom)) {
            // Android 13 ships the legacy "telecom" command; newer releases use "cmd telecom".
            ok = (run("telecom", "add-or-remove-call-companion-app", pkg, "1") ||
                run("cmd", "telecom", "add-or-remove-call-companion-app", pkg, "1")) && ok
        }
        return ok
    }

    /**
     * Submit an SMS as uid 2000 (com.android.shell). MIUI China builds show a per-message consent
     * screen for every third-party app (appId >= 10000, not system, not the default SMS app; see
     * MiuiSmsControllerImpl.startConsentUiIfNeeded) regardless of the "always allow" permission;
     * uid 2000 is below that range. The app's own sent/delivery PendingIntents are passed through, so
     * results still reach the app. Returns SMS_SUBMITTED, SMS_NOT_SUBMITTED (nothing reached the
     * radio; the caller may use its own path) or SMS_UNKNOWN (the call may have run; never resend).
     */
    private fun sendSms(subId: Int, to: String, parts: List<String>, sent: List<android.app.PendingIntent>,
                        delivery: List<android.app.PendingIntent>?): Int {
        if (subId < 0 || to.isBlank() || parts.isEmpty() || sent.size != parts.size || (delivery != null && delivery.size != parts.size)) return SMS_NOT_SUBMITTED
        val (isms, method) = try {
            val binder = Class.forName("android.os.ServiceManager").getMethod("getService", String::class.java)
                .invoke(null, "isms") as? android.os.IBinder ?: return SMS_NOT_SUBMITTED
            val service = Class.forName("com.android.internal.telephony.ISms\$Stub")
                .getMethod("asInterface", android.os.IBinder::class.java).invoke(null, binder) ?: return SMS_NOT_SUBMITTED
            // API 33: (subId, callingPkg, attributionTag, dest, scAddr, parts, sent, delivery, persist, messageId)
            val m = service.javaClass.methods.firstOrNull { it.name == "sendMultipartTextForSubscriber" && it.parameterTypes.size == 10 }
                ?: return SMS_NOT_SUBMITTED
            service to m
        } catch (_: Throwable) { return SMS_NOT_SUBMITTED }
        return try {
            method.invoke(isms, subId, "com.android.shell", null, to, null, parts, sent, delivery, true, 0L)
            SMS_SUBMITTED
        } catch (_: Throwable) { SMS_UNKNOWN }
    }

    companion object {
        const val DESCRIPTOR = "io.voipgw.gateway.ICallAudio"
        const val READ_SERVICE_SMS = 5
        const val SEND_SMS = 4
        const val SMS_NOT_SUBMITTED = 0
        const val SMS_SUBMITTED = 1
        const val SMS_UNKNOWN = 2
        private val RUNTIME_PERMISSIONS = listOf("CALL_PHONE", "ANSWER_PHONE_CALLS", "READ_PHONE_STATE",
            "READ_PHONE_NUMBERS", "RECEIVE_SMS", "SEND_SMS", "POST_NOTIFICATIONS")
        private const val MIUI_READ_SIM_OP = "10032"
        private val APP_OPS = listOf("RECEIVE_SMS", "RECEIVE_MMS", "SEND_SMS", "MANAGE_ONGOING_CALLS")
        const val SETUP = 1
        const val START = 2
        const val STOP = 3
        /** Shizuku's reserved destroy transaction. */
        const val DESTROY = 16777114
    }
}

/** A context attributed to com.android.shell so AudioFlinger accepts uid 2000 (see Voice SIP Agent notes). */
@TargetApi(33)
private class ShellContext(base: Context) : ContextWrapper(base) {
    override fun getPackageName() = "com.android.shell"
    override fun getOpPackageName() = "com.android.shell"
    override fun getAttributionSource(): AttributionSource = AttributionSource.Builder(Process.SHELL_UID).setPackageName("com.android.shell").build()
}

/**
 * Single clock: every downlink frame read from the baseband moves one frame in each direction.
 * Media frames match packages/protocol MediaFrame: 12-byte header, format 2 = 16 kHz / 1 = 8 kHz, 20 ms.
 */
@TargetApi(33)
@SuppressLint("MissingPermission", "WrongConstant")
private class AudioBridge(base: Context?, private val url: String, private val token: String) {
    private val context = base?.let(::ShellContext)
    private var record: AudioRecord? = null
    private var track: AudioTrack? = null
    private var socket: WebSocket? = null
    private var thread: Thread? = null
    @Volatile private var running = false
    private val inbound = ArrayDeque<ByteArray>()
    private var rate = 16000

    fun start(): Boolean {
        if (!url.startsWith("ws://") && !url.startsWith("wss://")) return false
        // The call stays in MODE_IN_CALL. Uplink audio is played to Telephony Tx, which this phone's
        // audio HAL serves with the in-call music uplink path (mixed into the voice call by the DSP).
        // MODE_CALL_REDIRECT routed the track to Telephony Tx as well, but the HAL then no longer fed
        // it into the call: the far end heard nothing (2026-12-01 20:04, routing log on the device).
        for (candidate in intArrayOf(16000, 8000)) {
            rate = candidate
            if (open()) break
            close()
        }
        if (record == null || track == null) return false
        val client = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).build()
        socket = client.newWebSocket(Request.Builder().url(url).header("Authorization", "Bearer " + token).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val frame = bytes.toByteArray()
                if (frame.size < 12 || frame[0].toInt() != 1 || frame[3].toInt() != 0) return
                val format = frame[1].toInt(); val silent = frame[2].toInt() and 4 != 0
                val expected = if (format == 2) 640 else if (format == 1) 320 else return
                val pcm = if (silent) ByteArray(expected) else frame.copyOfRange(12, frame.size)
                if (pcm.size != expected || expected != frameBytes()) return
                synchronized(inbound) { if (inbound.size >= 10) inbound.removeFirst(); inbound.addLast(pcm) }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { stop() }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { stop() }
        })
        running = true
        record?.startRecording(); track?.play()
        ensureTelephonyRoute()
        thread = Thread({ pump() }, "call-audio").apply { start() }
        return true
    }

    private fun frameBytes() = rate / 50 * 2

    /** Rebuilds the track once if the policy still routed it to a local output instead of Telephony Tx. */
    private fun ensureTelephonyRoute() {
        if (routedToTelephony(track)) return
        try { track?.stop() } catch (_: Exception) { }
        try { track?.release() } catch (_: Exception) { }
        track = try { buildTrack() } catch (_: Exception) { null }
        track?.play()
    }

    private fun routedToTelephony(t: AudioTrack?): Boolean {
        if (t == null) return false
        for (i in 0 until 10) {
            val device = t.routedDevice
            if (device != null) return device.type == android.media.AudioDeviceInfo.TYPE_TELEPHONY
            SystemClock.sleep(30)
        }
        return false
    }

    private fun open(): Boolean = try {
        val inFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        val recordAttributes = AudioAttributes.Builder().also {
            AudioAttributes.Builder::class.java.getMethod("setInternalCapturePreset", Int::class.javaPrimitiveType).invoke(it, 3) // VOICE_DOWNLINK
        }.build()
        val recordBuilder = AudioRecord.Builder().setAudioFormat(inFormat)
        AudioRecord.Builder::class.java.getMethod("setAudioAttributes", AudioAttributes::class.java).invoke(recordBuilder, recordAttributes)
        context?.let { recordBuilder.setContext(it) }
        record = recordBuilder.build().takeIf { it.state == AudioRecord.STATE_INITIALIZED }

        track = buildTrack()
        record != null && track != null
    } catch (_: Exception) { false }

    private fun buildTrack(): AudioTrack? {
        val outFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
        val trackAttributes = AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).also {
            AudioAttributes.Builder::class.java.getMethod("setSystemUsage", Int::class.javaPrimitiveType).invoke(it, 17) // USAGE_CALL_ASSISTANT
        }.build()
        val trackBuilder = AudioTrack.Builder().setAudioAttributes(trackAttributes).setAudioFormat(outFormat)
            .setBufferSizeInBytes(frameBytes() * 8)
        if (context != null) try {
            AudioTrack.Builder::class.java.getMethod("setContext", Context::class.java).invoke(trackBuilder, context)
        } catch (_: NoSuchMethodException) { }
        val built = trackBuilder.build().takeIf { it.state == AudioTrack.STATE_INITIALIZED } ?: return null
        // Pin the track to Telephony Tx when the shell can see that port; the policy otherwise decides.
        try {
            val audio = context?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            audio?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                ?.firstOrNull { it.type == android.media.AudioDeviceInfo.TYPE_TELEPHONY }
                ?.let { built.setPreferredDevice(it) }
        } catch (_: Exception) { }
        return built
    }

    private fun pump() {
        val size = frameBytes()
        val buffer = ByteArray(size)
        val silence = ByteArray(size)
        var seq = 0L
        val origin = SystemClock.elapsedRealtime()
        while (running) {
            val read = record?.read(buffer, 0, size) ?: -1
            if (read != size) { if (read < 0) break else continue }
            val frame = ByteArray(12 + size)
            frame[0] = 1; frame[1] = if (rate == 16000) 2 else 1; frame[2] = 0; frame[3] = 0
            writeUInt32(frame, 4, seq++)
            writeUInt32(frame, 8, SystemClock.elapsedRealtime() - origin)
            System.arraycopy(buffer, 0, frame, 12, size)
            socket?.send(ByteString.of(*frame))
            val up = synchronized(inbound) { if (inbound.isEmpty()) null else inbound.removeFirst() } ?: silence
            track?.write(up, 0, size)
        }
        stop()
    }

    private fun writeUInt32(target: ByteArray, offset: Int, value: Long) {
        val v = value and 0xffffffffL
        for (i in 0..3) target[offset + i] = (v ushr (8 * i)).toByte()
    }

    @Synchronized fun stop() {
        running = false
        socket?.close(1000, null); socket = null
        close()
    }

    private fun close() {
        try { record?.stop() } catch (_: Exception) { }
        try { record?.release() } catch (_: Exception) { }
        try { track?.stop() } catch (_: Exception) { }
        try { track?.release() } catch (_: Exception) { }
        record = null; track = null
    }
}
