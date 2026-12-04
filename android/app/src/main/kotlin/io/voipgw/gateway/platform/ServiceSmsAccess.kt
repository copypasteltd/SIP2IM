package io.voipgw.gateway.platform

import android.app.AppOpsManager
import android.content.Context
import android.os.Build
import io.voipgw.gateway.telephony.CallAudioClient

/** No shell commands on the app/UI thread. No noteOp, SMS access or default-SMS role. */
internal object ServiceSmsAccess {
    fun verifiedMiuiOp(): Int? = try {
        val props = Class.forName("android.os.SystemProperties").getMethod("get", String::class.java)
        val miui = listOf("ro.miui.ui.version.name", "ro.mi.os.version.name").any {
            (props.invoke(null, it) as? String).orEmpty().isNotEmpty()
        }
        val reflected = if (miui) AppOpsManager::class.java.getField("OP_READ_NOTIFICATION_SMS").getInt(null) else null
        ServiceSmsPermission.verifiedOp(miui, reflected)
    } catch (_: Exception) { null } catch (_: LinkageError) { null }

    fun effective(context: Context, op: Int, uid: Int, pkg: String): ServiceSmsPermission.State = try {
        val manager = context.getSystemService(Context.APP_OPS_SERVICE) ?: throw IllegalStateException()
        val mode = AppOpsManager::class.java.getMethod("checkOpNoThrow", Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType, String::class.java).invoke(manager, op, uid, pkg) as? Int
        ServiceSmsPermission.state(mode)
    } catch (_: Exception) { ServiceSmsPermission.State.UNOBSERVED }
      catch (_: LinkageError) { ServiceSmsPermission.State.UNOBSERVED }

    /** Direct system Binder fallback; never constructs an ActivityThread on OEM ROMs. */
    private fun appOpsService(): Pair<Class<*>, Any>? = try {
        val binder = Class.forName("android.os.ServiceManager").getMethod("getService", String::class.java)
            .invoke(null, "appops") as? android.os.IBinder ?: throw IllegalStateException()
        val type = Class.forName("com.android.internal.app.IAppOpsService")
        val service = Class.forName("com.android.internal.app.IAppOpsService\$Stub")
            .getMethod("asInterface", android.os.IBinder::class.java).invoke(null, binder) ?: throw IllegalStateException()
        type to service
    } catch (_: Exception) { null } catch (_: LinkageError) { null }

    fun matchesPackage(uid: Int, pkg: String): Boolean = try {
        val (type, service) = appOpsService() ?: throw IllegalStateException()
        type.getMethod("checkPackage", Int::class.javaPrimitiveType, String::class.java)
            .invoke(service, uid, pkg) == 0
    } catch (_: Exception) { false } catch (_: LinkageError) { false }

    fun effectiveFromBinder(op: Int, uid: Int, pkg: String): ServiceSmsPermission.State = try {
        val (type, service) = appOpsService() ?: throw IllegalStateException()
        val mode = type.getMethod("checkOperation", Int::class.javaPrimitiveType, Int::class.javaPrimitiveType,
            String::class.java).invoke(service, op, uid, pkg) as? Int
        ServiceSmsPermission.state(mode)
    } catch (_: Exception) { ServiceSmsPermission.State.UNOBSERVED }
      catch (_: LinkageError) { ServiceSmsPermission.State.UNOBSERVED }

    fun read(context: Context): ServiceSmsPermission.Readback {
        if (Build.VERSION.SDK_INT < 33) return ServiceSmsPermission.Readback()
        return CallAudioClient.serviceSmsPermission(context.packageName, android.os.Process.myUid())
    }
}
