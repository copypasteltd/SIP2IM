package io.voipgw.gateway.core

import android.app.Service
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import io.voipgw.gateway.platform.ApiLevel
import io.voipgw.gateway.platform.CapabilityProber
import io.voipgw.gateway.platform.SimSnapshot
import io.voipgw.gateway.platform.SimSubscriptionChanges
import io.voipgw.gateway.platform.HeartbeatObservation
import io.voipgw.gateway.sms.InboundSmsWake
import io.voipgw.gateway.sms.SmsSendAttempt
import io.voipgw.gateway.sms.SmsTaskStore
import io.voipgw.gateway.sms.SmsSender
import android.Manifest
import android.content.pm.PackageManager
import io.voipgw.protocol.Identifiers
import io.voipgw.protocol.OutboxPacer
import io.voipgw.protocol.SimReadiness
import io.voipgw.protocol.DeviceCommandDecoder
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.util.Locale
import java.util.concurrent.TimeUnit

/** Foreground connection and durable SMS command routing. */
class GatewayService : Service() {
    companion object {
        private const val ACTION_INITIAL_BIND = "io.voipgw.gateway.INITIAL_BIND"
        private const val ACTION_BOOT_START = "io.voipgw.gateway.BOOT_START"
        private const val ACTION_INBOUND_SMS = "io.voipgw.gateway.INBOUND_SMS_WAKE"
        private const val EXTRA_INBOUND_EVENT = "io.voipgw.gateway.INBOUND_EVENT_ID"
        private const val EXTRA_BINDING_ID = "io.voipgw.gateway.BINDING_ID"

        internal fun startIntent(context: android.content.Context, bindingId: String): Intent =
            Intent(context, GatewayService::class.java).setAction(ACTION_INITIAL_BIND).putExtra(EXTRA_BINDING_ID, bindingId)

        internal fun bootStartIntent(context: android.content.Context, bindingId: String): Intent =
            Intent(context, GatewayService::class.java).setAction(ACTION_BOOT_START).putExtra(EXTRA_BINDING_ID, bindingId)

        internal fun inboundSmsStartIntent(context: android.content.Context, bindingId: String, eventId: String): Intent =
            Intent(context, GatewayService::class.java).setAction(ACTION_INBOUND_SMS)
                .putExtra(EXTRA_BINDING_ID, bindingId).putExtra(EXTRA_INBOUND_EVENT, eventId)
    }
    private val handler = Handler(Looper.getMainLooper())
    private val lifecycle = LifecycleGate()
    private val connectionLock = Any()
    private lateinit var observationToken: Any
    private var wakeRegistered = false
    private var pauseRegistered = false
    private var subscriptionObserver: Closeable? = null
    private val client = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).followRedirects(false).build()
    private var socket: WebSocket? = null
    private var session: Session? = null
    private var reconnectTicket = 0L
    @Volatile private var terminal = false
    // Reconnect may use only the binding originally accepted by this service instance.
    private var serviceBindingId: String? = null
    @Volatile private var stopped = false
    private lateinit var credentials: Credentials
    private lateinit var execution: GatewayExecution
    private lateinit var outbox: Outbox
    private lateinit var commandLedger: CommandLedger
    private lateinit var smsStore: SmsTaskStore
    private val pacer = OutboxPacer()
    private val reconnectBackoff = OutboxReconnectBackoff(pacer)

    private inner class Session(val connection: BindingConnection) {
        val bindingId get() = connection.identity.id
        var helloDeadline: HelloDeadline? = null
        val eventAck = OutboxAckWatchdog(
            postDelayed = { task, delay -> handler.postDelayed(task, delay) },
            removeCallbacks = { handler.removeCallbacks(it) },
            withConnectionLock = { work -> lifecycle.run { synchronized(connectionLock) { work() } } },
        )
        val drain = CooperativeDrain(
            post = { task -> handler.post { lifecycle.run { task.run() } }; Unit },
            stopped = { stopped || !execution.isReady(connection) },
            paused = ::locallyPaused,
            boundary = { smsStore.queueBoundary(connection) },
            page = { after, boundary -> smsStore.queuePage(connection, after, boundary, 32) },
            key = { it.rowId },
            process = { row -> processSms(this, row.taskId, row.payload) }
        )
    }

    private val outboxWake: () -> Unit = {
        handler.post { lifecycle.run { withCurrentSocket { active, ws -> flushNext(active, ws) } } }
    }
    private var currentSmsReceive: CapabilityProber.Observation? = null
    private var lastSnapshotState: String? = null
    private var lastSnapshotAckAt = 0L
    private var pendingSnapshotId: String? = null
    private var pendingSnapshotAt = 0L
    private val pauseListener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == "paused") rescheduleHeartbeat()
    }
    private val subscriptionRefresh = Runnable {
        lifecycle.run {
            if (!stopped && !terminal) withCurrentSocket { active, ws ->
                try {
                    execution.runReady(active.connection, { false }) {
                        refreshStatus(active, ws)
                        active.drain.wake()
                        Unit
                    }
                } catch (_: RuntimeException) { cancelConnection(active, ws) }
            }
        }
    }
    private fun observeSubscriptions() {
        if (subscriptionObserver != null || stopped || terminal) return
        subscriptionObserver = SimSubscriptionChanges.observe(this) {
            if (!stopped && !terminal) {
                handler.removeCallbacks(subscriptionRefresh)
                handler.postDelayed(subscriptionRefresh, 250L)
            }
        }
    }
    private val heartbeat = object : Runnable {
        override fun run() = lifecycle.run heartbeatWork@{
            if (stopped || terminal) return@heartbeatWork
            observeSubscriptions()
            withCurrentSocket { active, ws ->
                try {
                    execution.runReady(active.connection, { false }) {
                        refreshStatus(active, ws)
                        flushNext(active, ws)
                        if (execution.isReady(active.connection)) {
                            HeartbeatObservation.payload(this@GatewayService)?.let {
                                check(sendOn(ws, "heartbeat", it))
                                GatewayActivity.heartbeatSent(active.connection.identity.id, System.currentTimeMillis())
                            }
                            active.drain.wake()
                        }
                        Unit
                    }
                } catch (_: RuntimeException) { cancelConnection(active, ws) }
            }
            if (!stopped && !terminal) {
                val seconds = serviceBindingId?.let { commandLedger.config(it, "heartbeatSec") }?.toLongOrNull() ?: 30L
                handler.postDelayed(this, seconds * 1000L)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        observationToken = GatewayConnectionObservation.state.beginInstance()
        GatewayLocaleChanges.hints.begin(observationToken)
        try {
            credentials = Credentials(this)
            execution = GatewayExecution(credentials.fence)
            outbox = Outbox.shared(this)
            commandLedger = CommandLedger(this)
            smsStore = SmsTaskStore(this)
            startForeground(GatewayForegroundNotification.ID, GatewayForegroundNotification.create(this))
            observeSubscriptions()
            OutboxWake.register(outboxWake); wakeRegistered = true
            getSharedPreferences("gateway", MODE_PRIVATE).registerOnSharedPreferenceChangeListener(pauseListener); pauseRegistered = true
        } catch (failure: Throwable) {
            stopResources()
            throw failure
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val smsWake = intent?.action == ACTION_INBOUND_SMS
        val bootStart = intent?.action == ACTION_BOOT_START
        val freshBootStart = bootStart && (flags and (START_FLAG_REDELIVERY or START_FLAG_RETRY)) == 0
        val requested = intent?.takeIf { it.action == ACTION_INITIAL_BIND || smsWake || freshBootStart }?.getStringExtra(EXTRA_BINDING_ID)
        var admitted = false
        var keepCurrent = false
        lifecycle.run {
            synchronized(connectionLock) {
                if (stopped || terminal) return@synchronized
                val current = credentials.fence.startBindingId() ?: return@synchronized
                val pinned = serviceBindingId
                val eligible = requested == current && (!smsWake ||
                    InboundSmsWake.mayStart(this, current, intent?.getStringExtra(EXTRA_INBOUND_EVENT), outbox))
                if (pinned == current) {
                    // Reject a stale start without stopping the already admitted instance.
                    keepCurrent = true
                    admitted = eligible
                } else if (pinned == null && eligible) {
                    serviceBindingId = current
                    connect(current)
                    admitted = !terminal && credentials.fence.startBindingId() == current
                    keepCurrent = admitted
                }
            }
        }
        if (!keepCurrent) stopSelf(startId)
        // Boot and SMS requests are not eligible for system Intent redelivery.
        return if (admitted && !smsWake && !bootStart) START_REDELIVER_INTENT else START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // Caller holds connectionLock. Publish the socket before listeners enter the lock.
    private fun connect(expectedBindingId: String) {
        if (stopped || terminal || session != null || serviceBindingId != expectedBindingId) return
        val connection = execution.open(expectedBindingId)
        if (connection == null) {
            terminal = true
            Credentials.notifyBindingObservers()
            stopSelf()
            return
        }
        val active = Session(connection)
        session = active
        updateConnectionObservation { beginConnection(observationToken, connection) }
        try {
            val origin = connection.identity.origin
            val url = "ws://" + origin.removePrefix("http://") + "/ws/device"
            socket = client.newWebSocket(Request.Builder().url(url).build(), listener(active))
        } catch (_: RuntimeException) {
            finishConnection(active)
        }
    }

    private fun listener(active: Session) = object : WebSocketListener() {
        private fun current(ws: WebSocket, block: () -> Unit) {
            lifecycle.run {
                synchronized(connectionLock) {
                    if (!stopped && session === active && socket === ws) block()
                }
            }
        }

        override fun onOpen(webSocket: WebSocket, response: Response) = current(webSocket) {
            if (active.connection.disconnected || active.helloDeadline != null) return@current
            try {
                val deadline = HelloDeadline(
                    now = android.os.SystemClock::elapsedRealtime,
                    postDelayed = { task, delay -> handler.postDelayed(task, delay) },
                    removeCallbacks = { handler.removeCallbacks(it) },
                    withCurrent = { work -> current(webSocket, work) },
                    onExpired = { retireConnection(active, webSocket) },
                )
                active.helloDeadline = deadline
                if (!deadline.arm()) return@current
                val info = packageManager.getPackageInfo(packageName, 0)
                if (!deadline.allowsReply()) return@current
                check(sendOn(webSocket, "hello", JSONObject().put("token", active.connection.identity.token)
                    .put("apkVersion", info.versionName ?: "unknown").put("apkCode", info.versionCode)
                    .put("protocol", 1).put("manufacturer", Build.MANUFACTURER).put("model", Build.MODEL)
                    .put("apiLevel", Build.VERSION.SDK_INT).put("locale", Locale.getDefault().toString().replace('_', '-'))
                    .also { if (Build.VERSION.SDK_INT >= 33) it.put("capabilities", JSONObject().put("callGeneration", true)) }))
                updateConnectionObservation { awaitingHello(observationToken, active.connection) }
            } catch (_: Exception) { retireConnection(active, webSocket) }
        }

        override fun onMessage(webSocket: WebSocket, text: String) = current(webSocket) {
            if (active.connection.disconnected) return@current
            try {
                when (val frame = DeviceCommandDecoder.decode(text) ?: return@current) {
                    is DeviceCommandDecoder.Hello -> handleHello(active, webSocket, frame)
                    is DeviceCommandDecoder.ReadyFrame -> execution.runReady(active.connection, { false }) {
                        when (frame) {
                            is DeviceCommandDecoder.Ack -> handleDeviceAck(active, webSocket, frame)
                            is DeviceCommandDecoder.Action -> handleAction(active, webSocket, frame)
                        }
                    }
                }
            } catch (_: Exception) { cancelConnection(active, webSocket) }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            observeConnectionDisconnect(active)
            current(webSocket) { finishConnection(active) }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            observeConnectionDisconnect(active, GatewayExecution.terminalReason(code))
            current(webSocket) { finishConnection(active) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            observeConnectionDisconnect(active, GatewayExecution.terminalReason(code))
            current(webSocket) { finishConnection(active) }
            try { webSocket.close(code, null) } catch (_: RuntimeException) { webSocket.cancel() }
        }
    }

    private fun handleHello(active: Session, ws: WebSocket, frame: DeviceCommandDecoder.Hello) {
        val deadline = active.helloDeadline ?: return retireConnection(active, ws)
        if (!deadline.allowsReply()) return
        val hello = execution.hello(active.connection, frame.deviceId) {
            val values = checkNotNull(frame.config).strings()
            commandLedger.applyConfig(active.bindingId, values)
            lastSnapshotState = null; lastSnapshotAckAt = 0; pendingSnapshotId = null
            // SIM inventory and SMS permission observations are independent.
            refreshStatus(active, ws)
        }
        when (hello) {
            GatewayExecution.Hello.ACCEPTED -> {
                deadline.accepted()
                if (Build.VERSION.SDK_INT >= 33) attachCalls(active)
                updateConnectionObservation { helloAccepted(observationToken, active.connection) }
                if (frame.config?.locale != null) notifyLocaleCommitted(active)
                reconnectBackoff.helloAccepted()
                rescheduleHeartbeat()
                flushNext(active, ws)
            }
            GatewayExecution.Hello.DUPLICATE -> Unit
            GatewayExecution.Hello.IDENTITY_MISMATCH, GatewayExecution.Hello.STALE -> cancelConnection(active, ws)
        }
    }

    private fun refreshStatus(active: Session, ws: WebSocket): Boolean {
        val inventory = SimSnapshot.observe(this)
        val sims = inventory?.sims ?: JSONArray()
        val authoritative = inventory?.authoritative == true
        val permissions = JSONArray()
        for (name in arrayOf(Manifest.permission.RECEIVE_SMS, Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE))
            permissions.put(JSONObject().put("name", name).put("granted", checkCallingOrSelfPermission(name) == PackageManager.PERMISSION_GRANTED))
        val probes = JSONObject()
        val observations = commandLedger.probeObservations(active.bindingId)
        for (name in CapabilityProber.names) {
            // RECEIVE_SMS and the optional OEM service-SMS gate must be observed now, not a seven-day-old probe.
            val item = if (name == "smsReceive") {
                val observed = CapabilityProber.observe(this, name, System.currentTimeMillis().coerceAtLeast(1L))
                val previous = currentSmsReceive
                // Still read each pass. Keep an unchanged observation timestamp for at most 60 s,
                // while any allow/block/unknown transition immediately invalidates the snapshot key.
                if (previous == null || previous.result != observed.result || previous.detail != observed.detail ||
                    observed.probedAt - previous.probedAt !in 0L..59_999L) currentSmsReceive = observed
                checkNotNull(currentSmsReceive)
            } else observations[name] ?: CapabilityProber.untested
            probes.put(name, JSONObject().put("result", item.result).put("probedAt", item.probedAt).put("detail", item.detail ?: JSONObject.NULL))
        }
        val key = authoritative.toString() + sims.toString() + permissions.toString() + probes.toString()
        val now = android.os.SystemClock.elapsedRealtime()
        if (pendingSnapshotId != null && key == lastSnapshotState && now - pendingSnapshotAt < 10000) return true
        if (pendingSnapshotId == null && key == lastSnapshotState && lastSnapshotAckAt > 0 && now - lastSnapshotAckAt < 3600000) return true
        val id = Identifiers.event()
        val frame = envelope("status.snapshot", JSONObject().put("sims", sims).put("simsAuthoritative", authoritative).put("capabilityLevel", ApiLevel.tier(Build.VERSION.SDK_INT)).put("probes", probes).put("permissions", permissions), id)
        check(ws.send(frame.toString()))
        lastSnapshotState = key; pendingSnapshotId = id; pendingSnapshotAt = now
        return true
    }
    private fun handleDeviceAck(active: Session, ws: WebSocket, ack: DeviceCommandDecoder.Ack) {
        if (ack.refId == pendingSnapshotId) {
            pendingSnapshotId = null
            if (ack.ok) lastSnapshotAckAt = android.os.SystemClock.elapsedRealtime() else lastSnapshotState = null
        }
        acknowledgeAndFlush(active, ws, ack.refId, ack.ok)
    }

    private fun handleAction(active: Session, ws: WebSocket, action: DeviceCommandDecoder.Action) {
        val canonical = DeviceCommandDecoder.ledgerPayload(action) { JSONObject.quote(it) }
        when (action) {
            is DeviceCommandDecoder.Sms -> handleSms(active, ws, action, canonical, action.values)
            is DeviceCommandDecoder.Config -> {
                val saved = commandLedger.rememberConfig(active.bindingId, action.id, canonical, "", action.values.strings())
                if (saved.isEmpty()) {
                    // An exact replay may also return success; this only invalidates, never reapplies its value.
                    if (action.values.locale != null) notifyLocaleCommitted(active)
                    rescheduleHeartbeat()
                }
                sendCommandAck(ws, action.id, saved.ifEmpty { null })
            }
            is DeviceCommandDecoder.Probe -> handleProbe(active, ws, action, canonical)
            is DeviceCommandDecoder.UnsupportedCall -> {
                if (Build.VERSION.SDK_INT >= 33 && !locallyPaused()) {
                    val error = commandLedger.rememberCall(active.bindingId, action.id, action.kind.wire, canonical) {
                        io.voipgw.gateway.telephony.CallCommands.execute(action)
                    }
                    sendCommandAck(ws, action.id, error.ifEmpty { null })
                    return
                }
                // The decoder only establishes syntax, never call or media authority.
                val error = if (locallyPaused() && (action.kind == DeviceCommandDecoder.Kind.DIAL ||
                    action.kind == DeviceCommandDecoder.Kind.ANSWER)) "DEVICE_DISABLED" else "CAPABILITY_UNSUPPORTED"
                val saved = commandLedger.rememberTyped(active.bindingId, action.id, action.kind.wire, canonical, error)
                sendCommandAck(ws, action.id, saved.ifEmpty { "CONFLICT" })
            }
            is DeviceCommandDecoder.InvalidAction -> {
                if (action.kind == DeviceCommandDecoder.Kind.SMS) handleSms(active, ws, action, canonical, null)
                else {
                    val saved = commandLedger.rememberTyped(active.bindingId, action.id, action.kind.wire, canonical, "BAD_MESSAGE")
                    sendCommandAck(ws, action.id, saved.ifEmpty { "CONFLICT" })
                }
            }
        }
    }

    private fun handleProbe(active: Session, ws: WebSocket, action: DeviceCommandDecoder.Probe, canonical: String) {
        val saved = commandLedger.rememberProbe(action.id, active.bindingId, canonical, "") {
            val at = System.currentTimeMillis().coerceAtLeast(1L)
            action.names.associateWith { CapabilityProber.observe(this, it, at) }
        }
        // This ACK is only for stored observations; it is not evidence of a send or call.
        check(sendCommandAck(ws, action.id, saved.ifEmpty { null }))
        if (saved.isEmpty()) refreshStatus(active, ws)
    }

    private fun sendCommandAck(ws: WebSocket, id: String, error: String?): Boolean =
        sendOn(ws, "ack", JSONObject().put("refId", id).put("ok", error == null).put("error", error ?: JSONObject.NULL))

    private fun notifyLocaleCommitted(active: Session) {
        handler.post {
            GatewayLocaleChanges.hints.publish(observationToken) {
                !stopped && !terminal && credentials.fence.owns(active.connection)
            }
        }
    }

    private fun rescheduleHeartbeat() {
        handler.post { if (!stopped && !terminal) { handler.removeCallbacks(heartbeat); handler.post(heartbeat) } }
    }

    private fun simReadiness(slot: Int, subId: Int?): SimReadiness.State = SimSnapshot.readiness(this, slot, subId)

    private fun handleSms(active: Session, ws: WebSocket, action: DeviceCommandDecoder.Action,
                          canonical: String, sms: DeviceCommandDecoder.SmsValues?) {
        val task = sms?.taskId ?: (action.original["taskId"] as? String).orEmpty()
        val error = when {
            sms == null -> "BAD_MESSAGE"
            locallyPaused() -> "DEVICE_DISABLED"
            else -> SmsSender(this).unavailable()?.queuedError
                ?: if (simReadiness(sms.slot, sms.subId) == SimReadiness.State.UNAVAILABLE) "SIM_NOT_READY" else null
        }
        val ack = smsStore.reserve(active.connection, action.id, task, canonical, error) ?: return
        val outcome = if (sms == null && ack.error == null) "CONFLICT" else ack.error
        check(sendCommandAck(ws, action.id, outcome))
        if (sms != null && ack.newlyReserved) handler.post { lifecycle.run { active.drain.wake() } }
    }

    /** Telecom/Shizuku call handling for API 33+ (I4). Events go through the durable outbox. */
    private fun attachCalls(active: Session) {
        val app = applicationContext
        io.voipgw.gateway.telephony.GatewayCalls.host = object : io.voipgw.gateway.telephony.GatewayCalls.Host {
            override fun emit(type: String, payload: JSONObject) {
                try { outbox.enqueue(type, payload.toString()); OutboxWake.notifyCommitted() } catch (_: RuntimeException) { }
            }
            override fun mediaUrl(path: String): Pair<String, String>? {
                if (!path.startsWith("/ws/media?")) return null
                val identity = active.connection.identity
                return ("ws://" + identity.origin.removePrefix("http://") + path) to identity.token
            }
            override fun context() = app
        }
        io.voipgw.gateway.telephony.CallAudioClient.ensure(app)
        io.voipgw.gateway.telephony.CallAudioClient.setup(packageName)
    }

    private fun locallyPaused() = getSharedPreferences("gateway", MODE_PRIVATE).getBoolean("paused", false)

    /** Each claim and final submission rechecks the exact connection and local pause. */
    private fun processSms(active: Session, task: String, raw: String) {
        if (!execution.isReady(active.connection) || locallyPaused()) return
        try {
            val payload = checkNotNull(DeviceCommandDecoder.decodeQueuedSms(raw))
            check(payload.taskId == task)
            val sub = payload.subId
            val sender = SmsSender(this)
            // A definite SMS denial is not an indeterminate SIM observation.
            sender.unavailable()?.queuedError?.let { error ->
                withSmsAuthority(active) { smsStore.failQueued(active.connection, task, error) }
                return
            }
            val slot = payload.slot
            when (simReadiness(slot, sub)) {
                SimReadiness.State.UNKNOWN -> return
                SimReadiness.State.UNAVAILABLE -> {
                    withSmsAuthority(active) { smsStore.failQueued(active.connection, task, "SIM_NOT_READY") }
                    return
                }
                SimReadiness.State.READY -> Unit
            }
            val attempt = SmsSendAttempt(task, active.bindingId, active.connection.generation)
            val result = sender.submit(
                attempt, payload.to, payload.body, sub,
                claim = { count -> claimSms(active, task, count) },
                dispatch = { send ->
                    withSmsAuthority(active) {
                        // A changed or unreadable SIM after the durable claim must not submit or replay it.
                        if (simReadiness(slot, sub) != SimReadiness.State.READY) false
                        // Subscription reads may block. Recheck after them before touching Android.
                        else execution.runReady(active.connection, ::locallyPaused) { send(); true } == true
                    } == true
                }
            )
            val error = when (result) {
                SmsSender.Result.NOT_SUBMITTED, SmsSender.Result.SUBMITTED, SmsSender.Result.UNKNOWN -> return
                else -> checkNotNull(result.queuedError)
            }
            withSmsAuthority(active) { smsStore.failQueued(active.connection, task, error) }
        } catch (_: Exception) {
            // The conditional update cannot overwrite a committed claim.
            try { withSmsAuthority(active) { smsStore.failQueued(active.connection, task, "INTERNAL") } } catch (_: Exception) { }
        }
    }

    private fun claimSms(active: Session, task: String, count: Int): Boolean = synchronized(connectionLock) {
        val ws = socket ?: return false
        if (stopped || session !== active) return false
        try {
            execution.runReady(active.connection, ::locallyPaused) { smsStore.claimWithParts(active.connection, task, count) } == true
        } catch (failure: RuntimeException) {
            // Retire this generation even if its uncertain claim rolled back.
            cancelConnection(active, ws)
            throw failure
        }
    }

    private fun <T : Any> withSmsAuthority(active: Session, block: () -> T): T? = synchronized(connectionLock) {
        if (stopped || session !== active || socket == null) null
        else execution.runReady(active.connection, ::locallyPaused, block)
    }

    private fun withCurrentSocket(block: (Session, WebSocket) -> Unit) {
        synchronized(connectionLock) {
            val active = session ?: return
            val ws = socket ?: return
            if (!stopped) block(active, ws)
        }
    }

    private inline fun updateConnectionObservation(change: ConnectionObservation.() -> Boolean) {
        val observation = GatewayConnectionObservation.state
        if (observation.change()) observation.notifyObservers()
    }

    private fun observeConnectionDisconnect(active: Session, reason: String? = null) {
        active.connection.observeDisconnect(reason)
        // Invalidate connected status without waiting for the lock or durable generation release.
        updateConnectionObservation { observeDisconnect(observationToken, active.connection) }
    }

    // Callers of connection mutation methods hold connectionLock.
    private fun cancelConnection(active: Session, ws: WebSocket) {
        active.eventAck.cancel()
        observeConnectionDisconnect(active)
        if (active.connection.terminalReason != null) finishConnection(active)
        ws.cancel()
    }

    private fun retireConnection(active: Session, ws: WebSocket) {
        if (stopped || session !== active || socket !== ws) return
        observeConnectionDisconnect(active)
        // Do not leave local recovery dependent on a later transport callback.
        try { finishConnection(active) } finally { ws.cancel() }
    }

    private fun finishConnection(active: Session) {
        if (stopped || session !== active) return
        active.helloDeadline?.close()
        active.eventAck.cancel()
        session = null; socket = null; pacer.reset()
        val released = execution.close(active.connection)
        updateConnectionObservation { finishConnection(observationToken, active.connection, released) }
        val ticket = ++reconnectTicket
        if (active.connection.terminalReason != null || !released) {
            terminal = true
            handler.removeCallbacks(heartbeat)
            Credentials.notifyBindingObservers()
            stopSelf()
            return
        }
        val delay = reconnectBackoff.nextDelay(active.bindingId)
        handler.postDelayed({ lifecycle.run {
            synchronized(connectionLock) {
                if (!stopped && !terminal && ticket == reconnectTicket) connect(active.bindingId)
            }
        } }, delay)
    }

    private fun acknowledgeAndFlush(active: Session, ws: WebSocket, ref: String, ok: Boolean) {
        if (reconnectBackoff.acknowledge(active.connection, pacer.generation(), ref, ok) { outbox.acknowledge(active.bindingId, ref) }) {
            active.eventAck.cancel()
            flushNext(active, ws)
        }
    }

    private fun flushNext(active: Session, ws: WebSocket) {
        try {
            execution.runReady(active.connection, { false }) {
                if (pacer.inFlight != null) return@runReady
                val event = outbox.pendingHead(active.bindingId)
                if (!execution.isReady(active.connection)) return@runReady
                reconnectBackoff.headObserved(active.bindingId, event?.id)
                if (event == null) return@runReady
                val frame = envelope(event.type, JSONObject(event.payload), event.id, event.createdAt)
                if (!execution.isReady(active.connection)) return@runReady
                check(ws.send(frame.toString()))
                val generation = pacer.generation()
                check(pacer.sent(generation, event.id))
                active.eventAck.arm {
                    if (!stopped && session === active && socket === ws && execution.isReady(active.connection) &&
                        reconnectBackoff.timeout(active.connection, generation, event.id)
                    ) retireConnection(active, ws)
                }
                outbox.attempted(active.bindingId, event.id)
            }
        } catch (_: Exception) { cancelConnection(active, ws) }
    }
    private fun envelope(type: String, payload: JSONObject, id: String = Identifiers.event(), ts: Long = System.currentTimeMillis()) = JSONObject().put("v", 1).put("type", type).put("id", id).put("ts", ts).put("payload", payload)
    private fun sendOn(ws: WebSocket, type: String, payload: JSONObject) = ws.send(envelope(type, payload).toString())
    private fun stopResources() {
        var observationEnded = false
        val old = synchronized(connectionLock) {
            stopped = true
            if (::observationToken.isInitialized) {
                GatewayLocaleChanges.hints.end(observationToken)
                observationEnded = GatewayConnectionObservation.state.endInstance(observationToken)
            }
            val previous = socket
            session?.let {
                it.helloDeadline?.close()
                it.eventAck.cancel()
                execution.close(it.connection)
            }
            session = null; socket = null; pacer.reset()
            previous
        }
        if (observationEnded) GatewayConnectionObservation.state.notifyObservers()
        Credentials.notifyBindingObservers()
        lifecycle.close {
            if (::commandLedger.isInitialized) Thread { commandLedger.close() }.start()
        }
        if (pauseRegistered) { getSharedPreferences("gateway", MODE_PRIVATE).unregisterOnSharedPreferenceChangeListener(pauseListener); pauseRegistered = false }
        if (wakeRegistered) { OutboxWake.unregister(outboxWake); wakeRegistered = false }
        subscriptionObserver?.close(); subscriptionObserver = null
        handler.removeCallbacksAndMessages(null)
        old?.close(1000, null)
        client.dispatcher().executorService().shutdown()
    }
    override fun onDestroy() { stopResources(); super.onDestroy() }
}
