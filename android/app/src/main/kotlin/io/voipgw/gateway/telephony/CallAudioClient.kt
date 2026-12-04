package io.voipgw.gateway.telephony

import android.annotation.TargetApi
import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import android.os.Parcel
import rikka.shizuku.Shizuku
import io.voipgw.gateway.platform.ServiceSmsPermission

/** App-side handle to the Shizuku shell service. Every call is best effort and never throws. */
@TargetApi(33)
object CallAudioClient {
    @Volatile private var binder: IBinder? = null
    @Volatile private var binding = false
    private var setupDone = false

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            binder = service?.takeIf { it.pingBinder() }
            binding = false
            setupPending?.let { pkg -> setupPending = null; setup(pkg) }
        }
        override fun onServiceDisconnected(name: ComponentName?) { binder = null; binding = false; setupDone = false }
    }
    @Volatile private var setupPending: String? = null

    fun available(): Boolean = try {
        Shizuku.pingBinder() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
    } catch (_: Exception) { false }

    /** Bind once; the shell process stays while the app process holds the binding. */
    fun ensure(context: Context) {
        if (binder?.pingBinder() == true || binding || !available()) return
        binding = true
        try {
            val args = Shizuku.UserServiceArgs(ComponentName(context.packageName, CallAudioUserService::class.java.name))
                .daemon(false).processNameSuffix("callaudio").debuggable(false).version(1)
            Shizuku.bindUserService(args, connection)
        } catch (_: Exception) { binding = false }
    }

    /** Grants call permissions and registers the Telecom companion override (lost when Telecom restarts). */
    fun setup(pkg: String): Boolean {
        val target = binder ?: run { setupPending = pkg; return false }
        val ok = transact(target, CallAudioUserService.SETUP) { it.writeString(pkg); it.writeInt(android.os.Process.myPid()); it.writeInt(android.os.Process.myUid()) }
        setupDone = ok
        return ok
    }

    /** Current OEM SMS permission, independent of call setupDone and never invokes setup. */
    internal fun serviceSmsPermission(pkg: String, uid: Int): ServiceSmsPermission.Readback {
        val target = binder?.takeIf { available() && it.pingBinder() } ?: return ServiceSmsPermission.Readback()
        val data = Parcel.obtain(); val reply = Parcel.obtain()
        return try {
            data.writeInterfaceToken(CallAudioUserService.DESCRIPTOR)
            data.writeString(pkg); data.writeInt(uid)
            if (!target.transact(CallAudioUserService.READ_SERVICE_SMS, data, reply, 0)) return ServiceSmsPermission.Readback()
            reply.readException()
            val state = ServiceSmsPermission.State.values().getOrNull(reply.readInt()) ?: return ServiceSmsPermission.Readback()
            val repair = ServiceSmsPermission.Repair.values().getOrNull(reply.readInt()) ?: return ServiceSmsPermission.Readback()
            ServiceSmsPermission.Readback(state, repair)
        } catch (_: Exception) { ServiceSmsPermission.Readback() }
          catch (_: LinkageError) { ServiceSmsPermission.Readback() }
        finally { data.recycle(); reply.recycle() }
    }

    fun isSetUp() = setupDone

    fun start(url: String, token: String): Boolean =
        binder?.let { transact(it, CallAudioUserService.START) { data -> data.writeString(url); data.writeString(token) } } ?: false

    enum class SmsOutcome { SUBMITTED, NOT_SUBMITTED, UNKNOWN }

    /** Send through the shell service. NOT_SUBMITTED only when the request provably never ran. */
    fun sendSms(subId: Int, to: String, parts: ArrayList<String>, sent: ArrayList<android.app.PendingIntent>,
                delivery: ArrayList<android.app.PendingIntent>?): SmsOutcome {
        val target = binder?.takeIf { setupDone && it.pingBinder() } ?: return SmsOutcome.NOT_SUBMITTED
        val data = Parcel.obtain(); val reply = Parcel.obtain()
        return try {
            data.writeInterfaceToken(CallAudioUserService.DESCRIPTOR)
            data.writeInt(subId); data.writeString(to); data.writeStringList(parts); data.writeTypedList(sent)
            if (delivery == null) data.writeInt(0) else { data.writeInt(1); data.writeTypedList(delivery) }
            if (!target.transact(CallAudioUserService.SEND_SMS, data, reply, 0)) return SmsOutcome.UNKNOWN
            reply.readException()
            when (reply.readInt()) {
                CallAudioUserService.SMS_SUBMITTED -> SmsOutcome.SUBMITTED
                CallAudioUserService.SMS_NOT_SUBMITTED -> SmsOutcome.NOT_SUBMITTED
                else -> SmsOutcome.UNKNOWN
            }
        } catch (_: Exception) {
            // The transaction may have reached the shell process before failing.
            SmsOutcome.UNKNOWN
        } finally { data.recycle(); reply.recycle() }
    }

    fun stop() { binder?.let { transact(it, CallAudioUserService.STOP, expectResult = false) {} } }

    private fun transact(target: IBinder, code: Int, expectResult: Boolean = true, write: (Parcel) -> Unit): Boolean {
        val data = Parcel.obtain(); val reply = Parcel.obtain()
        return try {
            data.writeInterfaceToken(CallAudioUserService.DESCRIPTOR)
            write(data)
            target.transact(code, data, reply, 0)
            reply.readException()
            !expectResult || reply.readInt() == 1
        } catch (_: Exception) { false } finally { data.recycle(); reply.recycle() }
    }
}
