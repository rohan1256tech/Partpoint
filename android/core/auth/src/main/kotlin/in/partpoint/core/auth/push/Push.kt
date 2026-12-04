package `in`.partpoint.core.auth.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.qualifiers.ApplicationContext
import `in`.partpoint.core.auth.AuthApi
import `in`.partpoint.core.auth.PushTokenBody
import `in`.partpoint.core.auth.R
import `in`.partpoint.core.auth.Session
import `in`.partpoint.core.auth.SessionManager
import `in`.partpoint.core.network.apiCall
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import java.util.concurrent.atomic.AtomicInteger
import javax.inject.Inject
import javax.inject.Singleton

/** Values from the client's Firebase project (gradle.properties). Empty = push is off. */
data class PushConfig(val projectId: String, val apiKey: String, val senderId: String, val appId: String) {
    val enabled get() = listOf(projectId, apiKey, senderId, appId).all { it.isNotBlank() }
}

const val CHANNEL_ORDERS = "orders"
const val CHANNEL_GENERAL = "general"
/** Rings like a call until the rider acts (channel settings can't change after creation, hence the version). */
const val CHANNEL_JOBS = "jobs_v1"
const val EXTRA_ORDER_ID = "orderId"
const val EXTRA_TYPE = "type"
/** On a job notification's intents: "open" (tapped / full screen) or "accept". */
const val EXTRA_JOB_ACTION = "jobAction"

/** How long a job offer stays on screen; matches the push's time to live on the server. */
const val JOB_OFFER_MS = 10 * 60_000L

object PushSetup {
    /** Call from Application.onCreate. Without a Google services file, Firebase is set up from [config]. */
    fun init(context: Context, config: PushConfig): Boolean {
        createChannels(context)
        if (!config.enabled) return false
        if (FirebaseApp.getApps(context).isEmpty()) {
            FirebaseApp.initializeApp(
                context,
                FirebaseOptions.Builder()
                    .setProjectId(config.projectId)
                    .setApiKey(config.apiKey)
                    .setGcmSenderId(config.senderId)
                    .setApplicationId(config.appId)
                    .build(),
            )
        }
        return true
    }

    private fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ORDERS, "Orders and deliveries", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "New orders and status changes"
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_GENERAL, "Account and announcements", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Account approval and messages from Sakshay Connect"
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_JOBS, "New delivery jobs", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Rings when a packed order is ready for pickup near you"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 600, 400, 600, 400, 600)
                setSound(
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            },
        )
    }
}

/** A push about an order arrived: open screens refresh themselves. */
data class OrderPush(val orderId: String, val status: String?)

/** A packed order offered to every online rider (backend offerJob). Areas only, no addresses. */
data class JobOffer(
    val orderId: String,
    val orderNumber: String,
    val earningPaise: Long,
    val pickupName: String?,
    val pickupCity: String,
    val dropCity: String,
    val dropPincode: String,
    val itemCount: Int,
    val receivedAt: Long = System.currentTimeMillis(),
    /** The rider pressed Accept on the notification: take it as soon as the app opens. */
    val autoAccept: Boolean = false,
) {
    companion object {
        fun from(data: Map<String, String?>): JobOffer? {
            if (data[EXTRA_TYPE] != "job") return null
            val id = data[EXTRA_ORDER_ID] ?: return null
            return JobOffer(
                orderId = id,
                orderNumber = data["orderNumber"].orEmpty(),
                earningPaise = data["earningPaise"]?.toLongOrNull() ?: 0,
                pickupName = data["pickupName"]?.takeIf { it.isNotBlank() },
                pickupCity = data["pickupCity"].orEmpty(),
                dropCity = data["dropCity"].orEmpty(),
                dropPincode = data["dropPincode"].orEmpty(),
                itemCount = data["itemCount"]?.toIntOrNull() ?: 0,
            )
        }
    }
}

/** Notification ids: one per order, one per job offer, one per announcement. */
internal fun orderNotificationId(orderId: String) = orderId.hashCode()
internal fun jobNotificationId(orderId: String) = "job:$orderId".hashCode()
internal fun announcementNotificationId(id: String) = "ann:$id".hashCode()

/**
 * Keeps this device's push token registered for whoever is signed in, and removes it on sign-out
 * so a shared phone stops receiving the previous user's notifications.
 */
@Singleton
class PushRegistrar @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: AuthApi,
    private val sessions: SessionManager,
    private val config: PushConfig,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _orderPushes = MutableSharedFlow<OrderPush>(extraBufferCapacity = 8)
    val orderPushes: SharedFlow<OrderPush> = _orderPushes.asSharedFlow()

    /** Order to open after the user tapped a notification. */
    private val _openOrder = MutableStateFlow<String?>(null)
    val openOrder: StateFlow<String?> = _openOrder.asStateFlow()

    /** The job offer to show as a full-screen popup in the rider app (newest wins). */
    private val _jobOffer = MutableStateFlow<JobOffer?>(null)
    val jobOffer: StateFlow<JobOffer?> = _jobOffer.asStateFlow()

    /** Number of visible screens that can show a job popup; while > 0 the app rings itself. */
    private val popupHosts = AtomicInteger(0)
    val popupShowing get() = popupHosts.get() > 0
    fun popupHostShown() = popupHosts.incrementAndGet()
    fun popupHostHidden() = popupHosts.decrementAndGet()

    fun start() {
        if (!config.enabled) return
        scope.launch {
            sessions.session.distinctUntilChangedBy { (it as? Session.Active)?.me?.id }.collect { s ->
                if (s is Session.Active) runCatching { register(FirebaseMessaging.getInstance().token.await()) }
            }
        }
    }

    fun onNewToken(token: String) {
        if (sessions.session.value is Session.Active) scope.launch { runCatching { register(token) } }
    }

    private suspend fun register(token: String) = apiCall { api.registerPushToken(PushTokenBody(token)) }

    /** Before signing out: stop this device receiving pushes for the account. Best effort. */
    suspend fun unregister() {
        if (!config.enabled) return
        runCatching {
            val token = FirebaseMessaging.getInstance().token.await()
            apiCall { api.removePushToken(PushTokenBody(token)) }
            FirebaseMessaging.getInstance().deleteToken().await()
        }
    }

    fun onOrderPush(orderId: String, status: String?) {
        _orderPushes.tryEmit(OrderPush(orderId, status))
    }

    fun onJobOffer(offer: JobOffer) {
        _jobOffer.value = offer
        onOrderPush(offer.orderId, "packed")
    }

    /** Taken by someone else, cancelled, accepted or skipped: stop ringing and hide it. */
    fun dismissJob(orderId: String) {
        _jobOffer.value?.takeIf { it.orderId == orderId }?.let { _jobOffer.value = null }
        NotificationManagerCompat.from(context).cancel(jobNotificationId(orderId))
    }

    fun handleLaunch(intent: Intent?) {
        intent ?: return
        val data = intent.extras?.keySet()?.associateWith { intent.extras?.getString(it) }.orEmpty()
        val offer = JobOffer.from(data)
        if (offer != null) {
            NotificationManagerCompat.from(context).cancel(jobNotificationId(offer.orderId))
            _jobOffer.value = offer.copy(autoAccept = intent.getStringExtra(EXTRA_JOB_ACTION) == "accept")
            return
        }
        intent.getStringExtra(EXTRA_ORDER_ID)?.let { _openOrder.value = it }
    }

    fun consumeOpenOrder() {
        _openOrder.value = null
    }
}

/** "Skip" on a job notification: just stop ringing. Other riders can still take it. */
@AndroidEntryPoint
class JobSkipReceiver : BroadcastReceiver() {
    @Inject lateinit var registrar: PushRegistrar
    override fun onReceive(context: Context, intent: Intent) {
        intent.getStringExtra(EXTRA_ORDER_ID)?.let { registrar.dismissJob(it) }
    }
}

/**
 * Receives pushes. The server sends data-only messages so the app always builds the notification
 * itself (actions, ringing job offers, withdrawing stale ones), whether open or not.
 */
@AndroidEntryPoint
class PartpointMessagingService : FirebaseMessagingService() {
    @Inject lateinit var registrar: PushRegistrar

    override fun onNewToken(token: String) = registrar.onNewToken(token)

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        val type = data[EXTRA_TYPE]
        val orderId = data[EXTRA_ORDER_ID]
        val nm = NotificationManagerCompat.from(this)
        when (type) {
            "job_gone" -> {
                if (orderId != null) {
                    registrar.dismissJob(orderId)
                    registrar.onOrderPush(orderId, null)
                }
                return
            }
            "announcement_gone" -> {
                data["announcementId"]?.let { nm.cancel(announcementNotificationId(it)) }
                return
            }
        }
        val offer = JobOffer.from(data)
        if (offer != null) {
            registrar.onJobOffer(offer)
            // The rider app is open and showing its own ringing popup.
            if (!registrar.popupShowing) post(jobNotificationId(offer.orderId), jobNotification(offer, data))
            return
        }
        if (orderId != null) registrar.onOrderPush(orderId, data["status"])
        val title = data["title"] ?: message.notification?.title ?: return
        val body = data["body"] ?: message.notification?.body.orEmpty()
        val announcementId = data["announcementId"]
        val id = when {
            orderId != null -> orderNotificationId(orderId)
            announcementId != null -> announcementNotificationId(announcementId)
            else -> (message.messageId ?: title).hashCode()
        }
        post(id, standardNotification(title, body, data))
    }

    private fun post(id: Int, notification: Notification) {
        val nm = NotificationManagerCompat.from(this)
        if (!nm.areNotificationsEnabled()) return
        try {
            nm.notify(id, notification)
        } catch (_: SecurityException) {
            // Permission was revoked between the check and the call.
        }
    }

    private fun launchIntent(data: Map<String, String>, requestKey: String, extra: Pair<String, String>? = null): PendingIntent? {
        val open = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        open.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        data.forEach { (k, v) -> open.putExtra(k, v) }
        extra?.let { open.putExtra(it.first, it.second) }
        return PendingIntent.getActivity(this, requestKey.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun standardNotification(title: String, body: String, data: Map<String, String>): Notification {
        val orderId = data[EXTRA_ORDER_ID]
        val isOrder = data[EXTRA_TYPE] == "order" || orderId != null
        val open = launchIntent(data, orderId ?: data["announcementId"] ?: title)
        val b = NotificationCompat.Builder(this, if (isOrder) CHANNEL_ORDERS else CHANNEL_GENERAL)
            .setSmallIcon(R.drawable.ic_stat_partpoint)
            .setColor(BRAND_COLOR)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(open)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
            .setPriority(if (isOrder) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(if (isOrder) NotificationCompat.CATEGORY_STATUS else NotificationCompat.CATEGORY_MESSAGE)
        data["orderNumber"]?.let { b.setSubText("Order #$it") }
        orderStep(data["status"])?.let { (step, of) -> b.setProgress(of, step, false) }
        if (isOrder && open != null) b.addAction(0, "View order", open)
        return b.build()
    }

    private fun jobNotification(offer: JobOffer, data: Map<String, String>): Notification {
        val open = launchIntent(data, "job-open:${offer.orderId}", EXTRA_JOB_ACTION to "open")
        val accept = launchIntent(data, "job-accept:${offer.orderId}", EXTRA_JOB_ACTION to "accept")
        val skip = PendingIntent.getBroadcast(
            this,
            "job-skip:${offer.orderId}".hashCode(),
            Intent(this, JobSkipReceiver::class.java).putExtra(EXTRA_ORDER_ID, offer.orderId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val title = data["title"] ?: "New delivery near you"
        val body = data["body"] ?: "${offer.pickupCity} → ${offer.dropCity} ${offer.dropPincode}"
        val n = NotificationCompat.Builder(this, CHANNEL_JOBS)
            .setSmallIcon(R.drawable.ic_stat_partpoint)
            .setColor(BRAND_COLOR)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$body\n${offer.itemCount} item(s) · Order #${offer.orderNumber}"))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            // Shows over the lock screen / other apps like an incoming call, where Android allows it.
            .setFullScreenIntent(open, true)
            .setTimeoutAfter(JOB_OFFER_MS)
            .setAutoCancel(true)
            .setOngoing(true)
            .addAction(0, "Skip", skip)
            .addAction(0, "Accept", accept)
            .build()
        // Keep ringing until the rider acts, like a call.
        n.flags = n.flags or Notification.FLAG_INSISTENT
        return n
    }

    private companion object {
        const val BRAND_COLOR = 0xFF0E8A5A.toInt()
        private val STEPS = listOf("placed", "forwarded", "accepted", "packed", "assigned", "out_for_delivery", "delivered")

        /** Where the order is on its journey, for the progress bar. Null when it's off the happy path. */
        fun orderStep(status: String?): Pair<Int, Int>? {
            val i = STEPS.indexOf(if (status == "picked_up") "out_for_delivery" else status ?: return null)
            return if (i < 0) null else (i + 1) to STEPS.size
        }
    }
}
