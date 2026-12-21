package `in`.partpoint.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.MyLocation
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.common.api.ResolvableApiException
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.LocationSettingsRequest
import com.google.android.gms.location.Priority
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.ui.BrandColors
import `in`.partpoint.core.ui.IconTile
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.SectionCard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

data class GeoPoint(val latitude: Double, val longitude: Double)

/** A shop's place has to be good enough for a rider to find the door, not just the area. */
private const val GOOD_ENOUGH_METRES = 150f

private fun Context.has(permission: String) = ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

@SuppressLint("MissingPermission") // callers check first; a revoked permission is caught below
private suspend fun Context.locateWith(manager: LocationManager, provider: String): Location? = suspendCancellableCoroutine { done ->
    val cancel = CancellationSignal()
    done.invokeOnCancellation { cancel.cancel() }
    try {
        LocationManagerCompat.getCurrentLocation(manager, provider, cancel, ContextCompat.getMainExecutor(this)) { if (done.isActive) done.resume(it) }
    } catch (_: SecurityException) {
        if (done.isActive) done.resume(null)
    }
}

@SuppressLint("MissingPermission")
private suspend fun Context.googleLocation(): Location? = try {
    withTimeoutOrNull(20_000) { LocationServices.getFusedLocationProviderClient(this@googleLocation).getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null).await() }
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

/** The system's "Turn on location?" question, when location is off and the phone can ask it. */
private suspend fun Context.turnOnRequest(): IntentSenderRequest? {
    val wanted = LocationSettingsRequest.Builder().addLocationRequest(LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 5_000).build()).setAlwaysShow(true).build()
    return try {
        LocationServices.getSettingsClient(this).checkLocationSettings(wanted).await()
        null
    } catch (e: CancellationException) {
        throw e
    } catch (e: ResolvableApiException) {
        IntentSenderRequest.Builder(e.resolution).build()
    } catch (_: Exception) {
        null
    }
}

/** Asks every way the phone has of finding itself (GPS is weak indoors) and keeps the most exact answer. */
private suspend fun Context.locate(): Location? = coroutineScope {
    // Google's own finder combines GPS, Wi-Fi and mobile towers. Phones without it use the ways below.
    googleLocation()?.takeIf { it.accuracy <= GOOD_ENOUGH_METRES }?.let { return@coroutineScope it }
    val manager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
    val providers = buildList {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(LocationManager.FUSED_PROVIDER)
        add(LocationManager.GPS_PROVIDER)
        add(LocationManager.NETWORK_PROVIDER)
    }.filter { it in manager.allProviders && manager.isProviderEnabled(it) }
    // A good fix from the first way ends the wait; otherwise compare what each of them found.
    val first = providers.firstOrNull()?.let { locateWith(manager, it) }
    if (first != null && first.accuracy <= 50f) return@coroutineScope first
    (listOf(first) + providers.drop(1).map { async { locateWith(manager, it) } }.awaitAll()).filterNotNull().minByOrNull { it.accuracy }
}

class ShopLocator internal constructor(private val begin: () -> Unit) {
    var busy by mutableStateOf(false)
        internal set
    var message by mutableStateOf<String?>(null)
        internal set

    /** Set when only the phone's settings can help; the message says why. */
    var openSettings by mutableStateOf<(() -> Unit)?>(null)
        internal set

    fun start() = begin()
}

/** Finds the phone once, when asked. Asks for the permission first and explains what went wrong. */
@Composable
fun rememberShopLocator(onFound: suspend (GeoPoint) -> Unit): ShopLocator {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val found by rememberUpdatedState(onFound)
    lateinit var locator: ShopLocator

    fun settingsButton(intent: Intent): () -> Unit = {
        try {
            context.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            // The message above already says what to do.
        }
    }

    fun find() {
        if (locator.busy) return
        locator.openSettings = null
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        scope.launch {
            locator.busy = true
            locator.message = null
            try {
                // Just after it is switched on, the phone needs a moment to report it.
                for (i in 1..10) if (LocationManagerCompat.isLocationEnabled(manager)) break else delay(200)
                val at = context.locate()
                locator.message = when {
                    at == null -> "Couldn't find you. Step near a door or window and try again."
                    at.accuracy > GOOD_ENOUGH_METRES -> "Your location isn't exact yet. Step near a door or window and try again."
                    else -> null
                }
                if (at != null && locator.message == null) found(GeoPoint(at.latitude, at.longitude))
            } catch (e: ApiException) {
                locator.message = e.message
            } finally {
                locator.busy = false
            }
        }
    }

    // The phone's own "Turn on location?" question: one tap turns it on without leaving the app.
    val turnOn = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) find() else locator.message = "Location is still off. Tap again and choose \"Turn on\"."
    }

    fun begin() {
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        if (LocationManagerCompat.isLocationEnabled(manager)) return find()
        scope.launch {
            val request = context.turnOnRequest()
            if (request != null) {
                locator.message = null
                turnOn.launch(request)
            } else if (LocationManagerCompat.isLocationEnabled(manager)) {
                find()
            } else {
                locator.message = "Location is off on your phone. Turn it on, then come back and tap again."
                locator.openSettings = settingsButton(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            }
        }
    }

    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        when {
            granted[Manifest.permission.ACCESS_FINE_LOCATION] == true -> begin()
            granted[Manifest.permission.ACCESS_COARSE_LOCATION] == true ->
                locator.message = "Choose \"Precise\" location, so riders reach your door and not just your area."
            else -> {
                locator.message = "Rabzo is not allowed to use your location. Allow it under Permissions in the settings, then tap again."
                locator.openSettings = settingsButton(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
            }
        }
    }
    val run by rememberUpdatedState {
        if (context.has(Manifest.permission.ACCESS_FINE_LOCATION)) begin()
        else ask.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
    }
    locator = remember { ShopLocator { run() } }
    return locator
}

/** "Are you at your shop right now?" Yes reads the location once and saves it as the shop's place. */
@Composable
fun AtShopCard(why: String, onLocated: suspend (GeoPoint) -> Unit, onSkip: (() -> Unit)?, modifier: Modifier = Modifier) {
    val locator = rememberShopLocator(onLocated)
    SectionCard(modifier, highlight = true) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Outlined.MyLocation, tint = BrandColors.Ink, background = BrandColors.Orange)
            Column(Modifier.padding(start = 12.dp)) {
                Text("Are you at your shop right now?", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(why, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        LocatorHelp(locator)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton("Yes, save this place", onClick = locator::start, loading = locator.busy, modifier = Modifier.weight(1f))
            if (onSkip != null) TextButton(onClick = onSkip, enabled = !locator.busy) { Text("Not now") }
        }
    }
}

/** The same question inside a form: the point is kept with the rest of the form until it is saved. */
@Composable
fun ShopLocationField(point: GeoPoint?, onPoint: suspend (GeoPoint) -> Unit) {
    val locator = rememberShopLocator { onPoint(it) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                if (point != null) Icons.Outlined.CheckCircle else Icons.Outlined.MyLocation,
                contentDescription = null,
                tint = if (point != null) SavingGreen else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Column(Modifier.padding(start = 10.dp).weight(1f)) {
                Text(if (point != null) "Shop location saved" else "Are you at your shop right now?", style = MaterialTheme.typography.titleSmall)
                Text("Riders use it to reach your door.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = locator::start, enabled = !locator.busy) {
                Text(if (locator.busy) "Finding…" else if (point != null) "Update" else "Yes, use it")
            }
        }
        LocatorHelp(locator)
    }
}

@Composable
private fun LocatorHelp(locator: ShopLocator) {
    locator.message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    locator.openSettings?.let { TextButton(onClick = it) { Text("Open settings") } }
}
