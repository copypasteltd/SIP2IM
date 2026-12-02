package io.voipgw.gateway.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.graphics.BitmapFactory
import io.voipgw.gateway.R
import io.voipgw.gateway.ui.MainActivity

/** Present the foreground service without suggesting that the socket is online. */
internal object GatewayForegroundNotification {
    const val CHANNEL_ID = "gateway"
    const val ID = 1
    private const val ACTION_OPEN_STATUS = "io.voipgw.gateway.action.OPEN_STATUS"

    @Suppress("DEPRECATION")
    fun create(context: Context): Notification {
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(NotificationChannel(
                CHANNEL_ID, context.getString(R.string.gateway_notification_channel), NotificationManager.IMPORTANCE_LOW
            ))
            Notification.Builder(context, CHANNEL_ID)
        } else Notification.Builder(context).setPriority(Notification.PRIORITY_LOW)

        // Open the UI only. Do not attach binding input, credentials, or service controls.
        // Older Android releases keep the notification but have no immutable action.
        if (Build.VERSION.SDK_INT >= 23) {
            val open = Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN_STATUS)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            builder.setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
        }
        return builder
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(context.getString(R.string.gateway_notification_text))
            // Android small icons are alpha-only system glyphs. Use the approved full-colour brand for the large icon.
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setLargeIcon(BitmapFactory.decodeResource(context.resources, R.drawable.sip2im_logo))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .also { if (Build.VERSION.SDK_INT >= 21) it.setVisibility(Notification.VISIBILITY_PRIVATE) }
            .build()
    }
}
