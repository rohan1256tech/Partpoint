package `in`.partpoint.app.shop

import kotlinx.coroutines.delay
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.Lifecycle
import `in`.partpoint.core.ui.itemsLabel
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.auth.push.NotificationPrompt
import `in`.partpoint.core.auth.push.RefreshOnOrderPush
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.StatusHero
import `in`.partpoint.core.ui.SectionCard
import `in`.partpoint.core.ui.InfoRow
import `in`.partpoint.core.ui.ItemLine
import `in`.partpoint.core.ui.BillRow
import `in`.partpoint.core.ui.CardDivider
import `in`.partpoint.core.ui.NoticeBanner
import `in`.partpoint.core.ui.Tone
import `in`.partpoint.core.ui.StepProgress
import `in`.partpoint.core.ui.IconTile
import `in`.partpoint.core.ui.LoadingViewModel
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Receipt
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material.icons.outlined.StarBorder
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.StatusPill
import `in`.partpoint.core.ui.dateTime
import `in`.partpoint.core.ui.humanize
import `in`.partpoint.core.ui.orderStatusColor
import `in`.partpoint.core.ui.rupees
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import javax.inject.Inject

// ------------------------------------------------------------------------------------- list

@HiltViewModel
class OrdersViewModel @Inject constructor(private val api: ShopApi) : LoadingViewModel<List<OrderSummary>>() {
    init {
        reload()
    }

    override suspend fun fetch() = api.orders().items
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrdersScreen(onOrder: (String) -> Unit, onBrowse: () -> Unit, vm: OrdersViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.reload() } // fresh statuses whenever the tab is opened
    RefreshOnOrderPush { vm.reload() }
    Scaffold(topBar = { TopAppBar(title = { Text("My orders") }) }) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> if (s.data.isEmpty()) {
                Box(Modifier.padding(padding)) {
                    MessageState(Icons.Outlined.Inventory2, "No orders yet", "Your orders and their delivery status will show up here.", "Start shopping" to onBrowse)
                }
            } else {
                PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                    val (ongoing, past) = s.data.partition { it.status !in setOf("delivered", "cancelled") }
                    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()) {
                        item { NotificationPrompt("retailer_orders", "Know when your parts are on the way", "Get a notification when we confirm your order, when it is on the way and when it arrives.") }
                        if (ongoing.isNotEmpty()) {
                            item { Text("In progress", style = MaterialTheme.typography.titleSmall) }
                            items(ongoing, key = { it.id }) { OrderRow(it) { onOrder(it.id) } }
                        }
                        if (past.isNotEmpty()) {
                            item { Text("Past orders", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp)) }
                            items(past, key = { it.id }) { OrderRow(it) { onOrder(it.id) } }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OrderRow(o: OrderSummary, onClick: () -> Unit) {
    Card(onClick = onClick, shape = RoundedCornerShape(18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Surface(shape = RoundedCornerShape(14.dp), color = orderStatusColor(o.status).copy(alpha = 0.12f), modifier = Modifier.size(48.dp)) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(Icons.Outlined.Inventory2, null, tint = orderStatusColor(o.status))
                }
            }
            Column(Modifier.padding(start = 12.dp).weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(o.orderNumber, style = MaterialTheme.typography.titleSmall, maxLines = 1)
                Text("${itemsLabel(o.itemCount)} · ${rupees(o.totalPaise)}" + if (o.paymentMethod == "pay_later") " · Pay later" else "", style = MaterialTheme.typography.bodyMedium)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(dateTime(o.createdAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                    StatusPill(friendlyStatus(o.status), orderStatusColor(o.status))
                }
                val step = trackIndex(o.status)
                if (step >= 0 && o.status != "delivered") {
                    StepProgress(step + 1, TRACK.size, fill = orderStatusColor(o.status), modifier = Modifier.padding(top = 4.dp))
                }
            }
        }
    }
}

/** Retailer-facing wording for each status. */
fun friendlyStatus(status: String) = when (status) {
    "placed" -> "Order placed"
    "forwarded" -> "Confirming stock"
    "accepted" -> "Confirmed"
    "packed" -> "Packed"
    "assigned" -> "Rider assigned"
    "picked_up", "out_for_delivery" -> "On the way"
    "delivered" -> "Delivered"
    "cancelled" -> "Cancelled"
    else -> humanize(status)
}

// ------------------------------------------------------------------------------------- detail

@HiltViewModel
class OrderDetailViewModel @Inject constructor(
    private val api: ShopApi,
    @ApplicationContext private val context: Context,
    handle: SavedStateHandle,
) : LoadingViewModel<OrderDetail>() {
    val id: String = checkNotNull(handle["id"])

    init {
        reload()
    }

    override suspend fun fetch() = api.order(id)

    /** Keeps an open order up to date without a spinner. Failures keep what is on screen. */
    suspend fun refreshQuietly() {
        try {
            val fresh = apiCall { api.order(id) }
            update { fresh }
        } catch (_: ApiException) {
            // No signal: the next refresh tries again.
        }
    }

    suspend fun cancel(reason: String?) {
        val updated = apiCall { api.cancelOrder(id, ReasonBody(reason)) }
        update { updated }
    }

    suspend fun rate(productId: String, rating: Int, comment: String?) = apiCall { api.review(id, productId, ReviewBody(rating, comment)) }

    /** Downloads the GST invoice into app storage and returns a shareable content:// URI. */
    suspend fun invoiceUri(orderNumber: String): Uri {
        val body = apiCall { api.invoice(id) }
        val file = withContext(Dispatchers.IO) {
            val dir = File(context.cacheDir, "invoices").apply { mkdirs() }
            File(dir, "$orderNumber.pdf").also { f -> body.byteStream().use { input -> f.outputStream().use { input.copyTo(it) } } }
        }
        return FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    }
}

private fun stepIndex(status: String) = when (status) {
    "placed", "forwarded" -> 0
    "accepted" -> 1
    "packed", "assigned" -> 2
    "picked_up", "out_for_delivery" -> 3
    "delivered" -> 4
    else -> -1
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrderDetailScreen(onBack: () -> Unit, onProduct: (String) -> Unit, vm: OrderDetailViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var confirmCancel by remember { mutableStateOf(false) }
    var invoiceBusy by remember { mutableStateOf(false) }
    RefreshOnOrderPush { vm.reload() }
    val status = (state as? Load.Ready)?.data?.status
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current
    LaunchedEffect(status) {
        if (status == null || status == "delivered" || status == "cancelled") return@LaunchedEffect
        // Only while the screen is visible, so it never drains the battery in the background.
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                vm.refreshQuietly()
                delay(if (status == "out_for_delivery") 10_000 else 20_000)
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text((state as? Load.Ready)?.data?.orderNumber ?: "Order") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                val o = s.data
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    val cancelled = o.status == "cancelled"
                    StatusHero(
                        eyebrow = "Order ${o.orderNumber}",
                        title = retailerHeadline(o.status),
                        subtitle = "Placed ${dateTime(o.createdAt)} · ${`in`.partpoint.core.ui.itemsLabel(o.items.sumOf { it.qty })}",
                        statusLabel = friendlyStatus(o.status),
                        progress = if (cancelled) null else (trackIndex(o.status) + 1) to TRACK.size,
                    )
                    if (o.siblings.isNotEmpty()) {
                        NoticeBanner(
                            "Your purchase ships in ${o.siblings.size + 1} parcels. The other parcel${if (o.siblings.size > 1) "s are" else " is"} ${o.siblings.joinToString { it.orderNumber }}, tracked separately under My orders.",
                            title = "Coming in ${o.siblings.size + 1} parcels",
                            icon = Icons.Outlined.Inventory2,
                        )
                    }

                    if (cancelled) {
                        NoticeBanner(o.cancelReason ?: "This order was cancelled.", title = "Order cancelled", tone = Tone.Error)
                    } else {
                        if (o.arriving) {
                            NoticeBanner(
                                if (o.paymentMethod == "pay_later") "Please meet the delivery partner with your delivery code. There's nothing to pay now."
                                else "Please meet the delivery partner with your delivery code and any payment you agreed.",
                                title = "Almost there",
                                tone = Tone.Warning,
                                icon = Icons.Outlined.LocalShipping,
                            )
                        }
                        if (o.deliveryOtp != null) DeliveryCode(o.deliveryOtp)
                        TrackingTimeline(o)
                    }

                    o.deliveryPartner?.let { rider ->
                        SectionCard {
                            InfoRow(Icons.Outlined.LocalShipping, "Your delivery partner", rider.name, detail = "Call if you need to guide them to your shop") {
                                if (rider.phone != null) {
                                    androidx.compose.material3.FilledTonalIconButton(onClick = { context.dial(rider.phone) }) {
                                        Icon(Icons.Outlined.Call, contentDescription = "Call ${rider.name}")
                                    }
                                }
                            }
                        }
                    }

                    SectionCard(title = "Items", icon = Icons.Outlined.Inventory2) {
                        o.items.forEachIndexed { idx, i ->
                            if (idx > 0) CardDivider()
                            ItemRow(i, delivered = o.status == "delivered", onProduct = onProduct) { rating, comment ->
                                try {
                                    vm.rate(i.productId, rating, comment)
                                    snackbar.showSnackbar("Thanks for rating ${i.productName}")
                                    true
                                } catch (e: ApiException) {
                                    snackbar.showSnackbar(e.message ?: "Couldn't save your rating")
                                    false
                                }
                            }
                        }
                    }

                    SectionCard(title = "Bill summary", icon = Icons.Outlined.Receipt) {
                        BillRow("Items total", rupees(o.subtotalPaise))
                        if (o.discountPaise > 0) BillRow("Coupon discount", "−" + rupees(o.discountPaise), valueColor = SavingGreen)
                        BillRow("Delivery", if (o.deliveryFeePaise == 0L) "Free" else rupees(o.deliveryFeePaise), valueColor = if (o.deliveryFeePaise == 0L) SavingGreen else Color.Unspecified)
                        CardDivider()
                        BillRow(if (o.paymentMethod == "pay_later") "To pay later" else "Total", rupees(o.totalPaise), emphasis = true)
                        if (o.discountPaise > 0) {
                            Text("You saved ${rupees(o.discountPaise)} on this order", style = MaterialTheme.typography.labelLarge, color = SavingGreen, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    o.payLater?.let { PayLaterCard(it, "Pay Sakshay Connect directly. Don't pay the delivery partner.") }

                    SectionCard {
                        val a = o.address
                        InfoRow(
                            Icons.Outlined.Storefront,
                            "Delivering to",
                            listOfNotNull(a.contactName, a.contactPhone).joinToString(" · ").ifBlank { "Your shop" },
                            detail = (listOfNotNull(a.line1, a.line2, a.landmark) + "${a.city} ${a.pincode}").joinToString(", "),
                        )
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (stepIndex(o.status) >= 2) {
                            SecondaryButton(
                                enabled = !invoiceBusy,
                                onClick = {
                                    scope.launch {
                                        invoiceBusy = true
                                        try {
                                            context.openPdf(vm.invoiceUri(o.orderNumber))
                                        } catch (e: ApiException) {
                                            snackbar.showSnackbar(e.message ?: "Couldn't download the invoice")
                                        } catch (_: ActivityNotFoundException) {
                                            snackbar.showSnackbar("Install a PDF viewer to open the invoice")
                                        } finally {
                                            invoiceBusy = false
                                        }
                                    }
                                },
                            ) {
                                Icon(Icons.Outlined.Receipt, null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(if (invoiceBusy) "Downloading…" else "GST invoice")
                            }
                        }
                        if (o.status == "placed" || o.status == "forwarded") { // the server allows retailer cancellation until the order is confirmed
                            TextButton(onClick = { confirmCancel = true }) { Text("Cancel order", color = MaterialTheme.colorScheme.error) }
                        }
                    }
                }
            }
        }
    }

    if (confirmCancel) {
        var reason by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { confirmCancel = false },
            title = { Text("Cancel this order?") },
            text = { OutlinedTextField(reason, { reason = it.take(300) }, label = { Text("Reason (optional)") }) },
            confirmButton = {
                TextButton(onClick = {
                    confirmCancel = false
                    scope.launch {
                        try {
                            vm.cancel(reason.trim().ifEmpty { null })
                            snackbar.showSnackbar("Order cancelled")
                        } catch (e: ApiException) {
                            snackbar.showSnackbar(e.message ?: "Couldn't cancel the order")
                        }
                    }
                }) { Text("Cancel order", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmCancel = false }) { Text("Keep order") } },
        )
    }
}

/** The big line at the top of the order: what is happening right now, in plain words. */
private fun retailerHeadline(status: String) = when (status) {
    "placed", "forwarded" -> "Confirming your order"
    "accepted" -> "Your parts are being prepared"
    "packed" -> "Packed, finding a rider"
    "assigned" -> "Rider is collecting your parcel"
    "picked_up" -> "Parcel picked up"
    "out_for_delivery" -> "Arriving soon"
    "delivered" -> "Delivered"
    "cancelled" -> "Order cancelled"
    else -> friendlyStatus(status)
}

private data class TrackStep(val status: String, val title: String, val now: String)

/** Every stage the retailer can see, with what is happening while the order sits there. */
private val TRACK = listOf(
    TrackStep("placed", "Order placed", "We are confirming stock for your order"),
    TrackStep("accepted", "Confirmed", "Your parts are being prepared"),
    TrackStep("packed", "Packed", "Packed with the GST invoice, waiting for a delivery partner"),
    TrackStep("assigned", "Delivery partner assigned", "On the way to collect your parcel"),
    TrackStep("picked_up", "Picked up", "Your parcel has been collected"),
    TrackStep("out_for_delivery", "Out for delivery", "Arriving soon: keep your delivery code ready"),
    TrackStep("delivered", "Delivered", "Delivered to your shop"),
)

private fun trackIndex(status: String) = when (status) {
    "placed", "forwarded" -> 0
    "accepted" -> 1
    "packed" -> 2
    "assigned" -> 3
    "picked_up" -> 4
    "out_for_delivery" -> 5
    "delivered" -> 6
    else -> -1
}

/** A vertical tracker: done steps ticked with their time, the current one highlighted. */
@Composable
private fun TrackingTimeline(o: OrderDetail) {
    val current = trackIndex(o.status)
    // When each stage was reached: the first event of that status (assigned: the latest, after a reassignment).
    val at = TRACK.associate { step ->
        val events = o.timeline.filter { it.status == step.status || (step.status == "placed" && it.status == "forwarded") }
        step.status to (if (step.status == "assigned") events.lastOrNull() else events.firstOrNull())?.at
    }
    SectionCard(title = "Track order", icon = Icons.Outlined.LocalShipping) {
        Column(Modifier.fillMaxWidth()) {
            TRACK.forEachIndexed { i, step ->
                val done = i < current || (i == current && step.status == "delivered")
                val isNow = i == current && !done
                Row(Modifier.fillMaxWidth().height(androidx.compose.foundation.layout.IntrinsicSize.Min)) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(36.dp)) {
                        when {
                            done -> Surface(shape = CircleShape, color = SavingGreen, modifier = Modifier.size(26.dp)) {
                                Icon(Icons.Outlined.Check, contentDescription = null, tint = Color.White, modifier = Modifier.padding(4.dp))
                            }
                            isNow -> Surface(shape = CircleShape, color = `in`.partpoint.core.ui.BrandColors.Yellow, modifier = Modifier.size(34.dp)) {
                                Icon(
                                    if (step.status in setOf("assigned", "picked_up", "out_for_delivery")) Icons.Outlined.LocalShipping else Icons.Outlined.Inventory2,
                                    contentDescription = null,
                                    tint = `in`.partpoint.core.ui.BrandColors.Ink,
                                    modifier = Modifier.padding(6.dp),
                                )
                            }
                            else -> Box(
                                Modifier.size(22.dp).border(2.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape),
                            )
                        }
                        if (i < TRACK.lastIndex) {
                            Box(
                                Modifier.width(2.dp).weight(1f).background(if (i < current) SavingGreen else MaterialTheme.colorScheme.outlineVariant),
                            )
                        }
                    }
                    Column(Modifier.padding(start = 12.dp, bottom = if (i < TRACK.lastIndex) 18.dp else 0.dp).weight(1f)) {
                        Text(
                            step.title,
                            style = if (isNow) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyLarge,
                            fontWeight = if (isNow || done) FontWeight.SemiBold else null,
                            color = if (done || isNow) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        val time = at[step.status]
                        when {
                            isNow -> Text(step.now, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            done && time != null -> Text(dateTime(time), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

/** The code the retailer gives the rider at the door. Large and spaced so it's easy to read out. */
@Composable
private fun DeliveryCode(code: String) {
    SectionCard(highlight = true) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Delivery code", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            // One box per digit, like an OTP, so it's easy to read out.
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = "Delivery code ${code.toCharArray().joinToString(" ")}" },
            ) {
                code.forEach { d ->
                    Surface(shape = RoundedCornerShape(12.dp), color = `in`.partpoint.core.ui.BrandColors.YellowSoft, modifier = Modifier.size(width = 52.dp, height = 60.dp)) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(d.toString(), fontSize = 30.sp, fontWeight = FontWeight.Bold, color = `in`.partpoint.core.ui.BrandColors.Ink)
                        }
                    }
                }
            }
            Text(
                "Give this code to the rider only after checking your parts.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
        }
    }
}

@Composable
private fun ItemRow(i: OrderItem, delivered: Boolean, onProduct: (String) -> Unit, rate: suspend (Int, String?) -> Boolean) {
    var rated by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    ItemLine(
        name = i.productName,
        detail = "${i.variantName} · ${i.qty} × ${rupees(i.unitPricePaise)}",
        amount = rupees(i.lineTotalPaise),
        onClick = { onProduct(i.productId) },
    ) {
        if (delivered) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 60.dp, top = 4.dp)) {
                Text(if (rated > 0) "Your rating" else "Rate this part", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                (1..5).forEach { star ->
                    IconButton(onClick = {
                        val previous = rated
                        rated = star
                        scope.launch { if (!rate(star, null)) rated = previous }
                    }, modifier = Modifier.size(36.dp)) {
                        Icon(
                            if (star <= rated) Icons.Outlined.Star else Icons.Outlined.StarBorder,
                            contentDescription = "$star star${if (star > 1) "s" else ""}",
                            tint = if (star <= rated) Color(0xFFF59E0B) else MaterialTheme.colorScheme.outline,
                        )
                    }
                }
            }
        }
    }
}

fun Context.dial(phone: String) {
    startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$phone")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

fun Context.openPdf(uri: Uri) {
    startActivity(
        Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/pdf")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
    )
}
