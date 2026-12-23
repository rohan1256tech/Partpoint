package `in`.partpoint.delivery

import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.auth.push.JobOffer
import `in`.partpoint.core.auth.push.PushRegistrar
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.BrandColors as Brand
import `in`.partpoint.core.ui.rupees
import `in`.partpoint.core.ui.distance
import androidx.compose.runtime.produceState
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** How long the popup rings before it gives up; the job stays in the list after that. */
private const val RING_MS = 45_000L

@HiltViewModel
class JobPopupViewModel @Inject constructor(val registrar: PushRegistrar, private val api: DeliveryApi) : ViewModel() {
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    /** First come, first served. Losing the race shows why, then the popup closes. */
    fun accept(offer: JobOffer, onTaken: (String) -> Unit) = viewModelScope.launch {
        if (_busy.value) return@launch
        _busy.value = true
        _error.value = null
        try {
            apiCall { api.take(offer.orderId) }
            registrar.dismissJob(offer.orderId)
            registrar.onOrderPush(offer.orderId, "assigned")
            onTaken(offer.orderId)
        } catch (e: ApiException) {
            _error.value = e.message ?: "Couldn't take this job"
            delay(2_500)
            _error.value = null
            registrar.dismissJob(offer.orderId)
            registrar.onOrderPush(offer.orderId, null)
        } finally {
            _busy.value = false
        }
    }

    /** The full addresses behind the offer; the notification itself carries only the areas. */
    suspend fun details(orderId: String): OpenJob? = runCatching { api.openJobs().items.firstOrNull { it.id == orderId } }.getOrNull()

    fun skip(offer: JobOffer) = registrar.dismissJob(offer.orderId)
}

/**
 * Rings and takes over the screen when a packed order is offered, like a ride-hailing app.
 * While this is on screen the system notification is not posted (the app rings itself).
 */
@Composable
fun JobOfferPopup(onTaken: (orderId: String) -> Unit, vm: JobPopupViewModel = hiltViewModel()) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        var shown = false
        val obs = LifecycleEventObserver { _, e ->
            if (e == Lifecycle.Event.ON_RESUME && !shown) { vm.registrar.popupHostShown(); shown = true }
            if (e == Lifecycle.Event.ON_PAUSE && shown) { vm.registrar.popupHostHidden(); shown = false }
        }
        lifecycle.addObserver(obs)
        onDispose {
            lifecycle.removeObserver(obs)
            if (shown) vm.registrar.popupHostHidden()
        }
    }

    val offer by vm.registrar.jobOffer.collectAsStateWithLifecycle()
    val o = offer ?: return
    // Stale offers (the phone was off for a while) are not worth ringing for.
    if (System.currentTimeMillis() - o.receivedAt > `in`.partpoint.core.auth.push.JOB_OFFER_MS) {
        LaunchedEffect(o) { vm.skip(o) }
        return
    }
    val busy by vm.busy.collectAsStateWithLifecycle()
    val error by vm.error.collectAsStateWithLifecycle()
    val taken by rememberUpdatedState(onTaken)

    LaunchedEffect(o) { if (o.autoAccept) vm.accept(o) { taken(it) } }
    if (!o.autoAccept) Ringing(o.orderId)

    val job by produceState<OpenJob?>(null, o.orderId) { value = vm.details(o.orderId) }
    var left by remember(o) { mutableFloatStateOf(1f) }
    LaunchedEffect(o) {
        val start = System.currentTimeMillis()
        while (true) {
            val gone = System.currentTimeMillis() - start
            left = (1f - gone.toFloat() / RING_MS).coerceAtLeast(0f)
            if (gone >= RING_MS) { vm.skip(o); break }
            delay(200)
        }
    }

    Dialog(onDismissRequest = {}, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnBackPress = false, dismissOnClickOutside = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.BottomCenter) {
            Surface(
                shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
                color = MaterialTheme.colorScheme.surface,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.systemBarsPadding().padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    LinearProgressIndicator(progress = { left }, modifier = Modifier.fillMaxWidth().height(6.dp), color = Brand.Green)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("New delivery", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(
                                if (o.earningPaise > 0) rupees(o.earningPaise) else "Delivery job",
                                style = MaterialTheme.typography.headlineMedium,
                                fontWeight = FontWeight.Bold,
                            )
                            Text("Order #${o.orderNumber} · ${o.itemCount} item${if (o.itemCount == 1) "" else "s"}", style = MaterialTheme.typography.bodyMedium)
                        }
                        Box(Modifier.size(56.dp).background(Brand.OrangeSoft, CircleShape), contentAlignment = Alignment.Center) {
                            Text("${(left * RING_MS / 1000).toInt()}s", fontWeight = FontWeight.Bold)
                        }
                    }
                    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Leg(Icons.Outlined.Storefront, "Pickup", listOfNotNull(o.pickupName, job?.pickup?.full() ?: o.pickupCity.ifBlank { null }).joinToString(", "))
                            Leg(Icons.Outlined.LocationOn, "Drop", job?.drop?.full() ?: "${o.dropCity} ${o.dropPincode}".trim())
                            val facts = listOfNotNull(job?.distanceKm?.let { "${distance(it)} trip" }, job?.collectPaise?.let { "Collect ${rupees(it)} at the door" })
                            if (facts.isNotEmpty()) Text(facts.joinToString(" · "), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Text(
                        "Names and phone numbers show once you accept.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedButton(onClick = { vm.skip(o) }, enabled = !busy, modifier = Modifier.weight(1f).height(56.dp)) { Text("Skip") }
                        Button(
                            onClick = { vm.accept(o) { taken(it) } },
                            enabled = !busy,
                            colors = ButtonDefaults.buttonColors(containerColor = Brand.Green, contentColor = Color.White),
                            modifier = Modifier.weight(2f).height(56.dp),
                        ) {
                            if (busy) CircularProgressIndicator(Modifier.size(22.dp), color = Color.White, strokeWidth = 2.dp)
                            else Text("Accept", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Leg(icon: ImageVector, label: String, value: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Brand.Green)
        Spacer(Modifier.width(10.dp))
        Column {
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value.ifBlank { "—" }, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
        }
    }
}

/** Plays the ringtone and vibrates while the popup is up. */
@Composable
private fun Ringing(key: String) {
    val context = LocalContext.current
    DisposableEffect(key) {
        val ringtone: Ringtone? = runCatching {
            RingtoneManager.getRingtone(context, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))?.apply {
                audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) isLooping = true
                play()
            }
        }.getOrNull()
        @Suppress("DEPRECATION")
        val vibrator = context.getSystemService(Vibrator::class.java)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 600, 400), 0))
            }
        }
        onDispose {
            runCatching { ringtone?.stop() }
            runCatching { vibrator?.cancel() }
        }
    }
}
