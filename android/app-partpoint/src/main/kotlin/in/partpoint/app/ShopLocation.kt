package `in`.partpoint.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import androidx.activity.compose.rememberLauncherForActivityResult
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
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.ui.BrandColors
import `in`.partpoint.core.ui.IconTile
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.SectionCard
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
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

/** Asks every way the phone has of finding itself (GPS is weak indoors) and keeps the most exact answer. */
private suspend fun Context.locate(): Location? = coroutineScope {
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

    fun start() = begin()
}

/** Finds the phone once, when asked. Asks for the permission first and explains what went wrong. */
@Composable
fun rememberShopLocator(onFound: suspend (GeoPoint) -> Unit): ShopLocator {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val found by rememberUpdatedState(onFound)
    lateinit var locator: ShopLocator

    fun find() {
        if (locator.busy) return
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        if (!LocationManagerCompat.isLocationEnabled(manager)) {
            locator.message = "Turn on location on your phone, then try again."
            return
        }
        scope.launch {
            locator.busy = true
            locator.message = null
            try {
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

    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        when {
            granted[Manifest.permission.ACCESS_FINE_LOCATION] == true -> find()
            granted[Manifest.permission.ACCESS_COARSE_LOCATION] == true ->
                locator.message = "Choose \"Precise\" location, so riders reach your door and not just your area."
            else -> locator.message = "Location is off for Rabzo. You can allow it in your phone's app settings."
        }
    }
    val run by rememberUpdatedState {
        if (context.has(Manifest.permission.ACCESS_FINE_LOCATION)) find()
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
        locator.message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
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
        locator.message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}
