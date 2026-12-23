package `in`.partpoint.app.shop

import kotlinx.coroutines.delay
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import androidx.lifecycle.viewModelScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.material.icons.outlined.Handshake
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
    private val query = MutableStateFlow("")

    init {
        reload()
        @OptIn(FlowPreview::class)
        viewModelScope.launch { query.debounce(300).map(::searchTerm).distinctUntilChanged().drop(1).collect { reload() } }
    }

    override suspend fun fetch() = api.orders(q = searchTerm(query.value)).items

    fun onQuery(q: String) {
        query.value = q
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrdersScreen(onOrder: (String) -> Unit, onBrowse: () -> Unit, vm: OrdersViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { vm.onQuery(text); vm.reload() } // fresh statuses whenever the tab is opened
    RefreshOnOrderPush { vm.reload() }
    Scaffold(topBar = {
        Column {
            TopAppBar(title = { Text("My orders") })
            SearchField(text, { text = it; vm.onQuery(it) }, "Search order number, shop or part", Modifier.padding(horizontal = 16.dp))
        }
    }) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> if (s.data.isEmpty()) {
                Box(Modifier.padding(padding)) {
                    if (searchTerm(text) != null) MessageState(Icons.Outlined.Inventory2, "No order matches \"${text.trim()}\"", "Try the order number, the shop or a part name.")
                    else MessageState(Icons.Outlined.Inventory2, "No orders yet", "Your orders and their delivery status will show up here.", "Visit the shops" to onBrowse)
                }
            } else {
                PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                    val (ongoing, past) = s.data.partition { it.status !in setOf("delivered", "cancelled") }
                    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()) {
                        item { NotificationPrompt("retailer_orders", "Know when your parts are on the way", "Get a notification when the shop accepts your order, when it is on the way and when it arrives.") }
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
                Text(o.wholesaler?.businessName ?: o.orderNumber, style = MaterialTheme.typography.titleSmall, maxLines = 1)
                Text("${itemsLabel(o.itemCount)} · ${rupees(o.totalPaise)}", style = MaterialTheme.typography.bodyMedium)
                Text(o.orderNumber, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(dateTime(o.createdAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                    StatusPill(friendlyStatus(o.status, o.cancelledBy), orderStatusColor(o.status))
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
fun friendlyStatus(status: String, cancelledBy: String? = null) = when (status) {
    "placed", "forwarded" -> "Waiting for the shop"
    "accepted" -> "Accepted"
    "packed" -> "Packed"
    "assigned" -> "Rider assigned"
    "picked_up", "out_for_delivery" -> "On the way"
    "delivered" -> "Delivered"
    "cancelled" -> if (cancelledBy == "wholesaler") "Not accepted" else "Cancelled"
    else -> humanize(status)
}

// ------------------------------------------------------------------------------------- detail

@HiltViewModel
class OrderDetailViewModel @Inject constructor(
    private val api: ShopApi,
    @ApplicationContext private val context: Context,
    private val photos: `in`.partpoint.app.sell.PhotoUploader,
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

    /** Uploads the photos, then sends the request; reloads the order so the new status shows. */
    suspend fun requestReplacement(items: List<ReplacementPick>, reason: String, uris: List<Uri>) {
        val keys = uris.map { uri -> photos.upload(uri) { size -> api.replacementPhotoUrl(id, `in`.partpoint.app.sell.UploadRequest(size)) } }
        apiCall { api.requestReplacement(id, ReplacementBody(items, reason, keys)) }
        refreshQuietly()
    }

    suspend fun withdrawReplacement(replacementId: String) {
        apiCall { api.withdrawReplacement(replacementId) }
        refreshQuietly()
    }

    suspend fun rate(productId: String, rating: Int, comment: String?) = apiCall { api.review(id, productId, ReviewBody(rating, comment)) }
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
fun OrderDetailScreen(onBack: () -> Unit, onProduct: (String) -> Unit, onShop: (String) -> Unit, onOrder: (String) -> Unit = {}, vm: OrderDetailViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var confirmCancel by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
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
                        title = if (cancelled && o.cancelledBy == "wholesaler") "The shop could not take it" else retailerHeadline(o.status),
                        subtitle = "Placed ${dateTime(o.createdAt)} · ${`in`.partpoint.core.ui.itemsLabel(o.items.sumOf { it.qty })}",
                        statusLabel = friendlyStatus(o.status, o.cancelledBy),
                        progress = if (cancelled) null else (trackIndex(o.status) + 1) to TRACK.size,
                    )

                    if (cancelled) {
                        val byShop = o.cancelledBy == "wholesaler"
                        NoticeBanner(o.cancelReason ?: "This order was cancelled.", title = if (byShop) "Not accepted by ${o.wholesaler?.businessName ?: "the shop"}" else "Order cancelled", tone = Tone.Error)
                        if (byShop) Text("Nothing is due. You can order the same parts from another shop.", style = MaterialTheme.typography.bodyMedium)
                    } else {
                        if (o.arriving) {
                            NoticeBanner(
                                if (o.collectPaise != null) "Please meet the delivery partner with your delivery code and ${rupees(o.collectPaise)}."
                                else "Please meet the delivery partner with your delivery code. There's nothing to hand over.",
                                title = "Almost there",
                                tone = Tone.Warning,
                                icon = Icons.Outlined.LocalShipping,
                            )
                        }
                        o.replacementFor?.let { NoticeBanner("Free replacement for order ${it.orderNumber}. Hand the faulty parts to the delivery partner when the new ones arrive.", title = "Replacement order", tone = Tone.Info) }
                        o.estimatedDeliveryAt?.let { ArrivalCard(it, o.status) }
                        if (o.deliveryOtp != null) DeliveryCode(o.deliveryOtp)
                        TrackingTimeline(o)
                    }

                    o.pickup?.let { shop ->
                        SectionCard {
                            InfoRow(Icons.Outlined.Storefront, "Ordered from", shop.businessName, detail = shop.oneLine().ifBlank { null }) {
                                if (shop.phone != null) {
                                    androidx.compose.material3.FilledTonalIconButton(onClick = { context.dial(shop.phone) }) {
                                        Icon(Icons.Outlined.Call, contentDescription = "Call ${shop.businessName}")
                                    }
                                }
                            }
                            o.wholesaler?.let { w -> TextButton(onClick = { onShop(w.id) }) { Text("Visit this shop") } }
                        }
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
                        BillRow("Total", rupees(o.totalPaise), emphasis = true)
                        if (o.discountPaise > 0) {
                            Text("You saved ${rupees(o.discountPaise)} on this order", style = MaterialTheme.typography.labelLarge, color = SavingGreen, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    ReplacementSection(
                        o,
                        onAsk = { asking = true },
                        onWithdraw = {
                            o.replacement?.let { r ->
                                scope.launch {
                                    try {
                                        vm.withdrawReplacement(r.id)
                                        snackbar.showSnackbar("Request withdrawn")
                                    } catch (e: ApiException) {
                                        snackbar.showSnackbar(e.message ?: "Couldn't withdraw the request")
                                    }
                                }
                            }
                        },
                        onOrder = onOrder,
                    )
                    if (o.payLater != null) PayLaterCard(o.payLater, "Settle directly with ${o.wholesaler?.businessName ?: "the shop"}. Nothing to hand to the delivery partner.")
                    else if (!cancelled) SettlementCard(o)

                    SectionCard {
                        val a = o.address
                        InfoRow(
                            Icons.Outlined.Storefront,
                            "Delivering to" + (o.distanceKm?.let { " · ${`in`.partpoint.core.ui.distance(it)} from the shop" } ?: ""),
                            listOfNotNull(a.contactName, a.contactPhone).joinToString(" · ").ifBlank { "Your shop" },
                            detail = (listOfNotNull(a.line1, a.line2, a.landmark) + "${a.city} ${a.pincode}").joinToString(", "),
                        )
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (o.status in setOf("placed", "forwarded", "accepted")) { // the server allows retailer cancellation until the shop has packed it
                            TextButton(onClick = { confirmCancel = true }) { Text("Cancel order", color = MaterialTheme.colorScheme.error) }
                        }
                    }
                }
            }
        }
    }

    val shown = (state as? Load.Ready)?.data
    if (asking && shown != null) {
        val already = shown.replacement?.takeIf { it.status in setOf("requested", "approved", "completed") }?.items?.associate { it.orderItemId to it.qty } ?: emptyMap()
        ReplacementForm(shown, already, onClose = { asking = false }) { items, reason, uris ->
            try {
                vm.requestReplacement(items, reason, uris)
                asking = false
                snackbar.showSnackbar("Request sent to the shop")
                null
            } catch (e: ApiException) {
                e.message ?: "Couldn't send the request"
            }
        }
    }

    if (confirmCancel) {
        var reason by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { confirmCancel = false },
            title = { Text("Cancel this order?") },
            text = { OutlinedTextField(reason, { reason = it.take(300) }, label = { Text("Reason (optional)") }, placeholder = { Text("Ordered by mistake") }) },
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
    "placed", "forwarded" -> "Waiting for the shop to accept"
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
    TrackStep("placed", "Order sent", "The shop is checking your order"),
    TrackStep("accepted", "Accepted by the shop", "Your parts are being prepared"),
    TrackStep("packed", "Packed", "Packed, waiting for a delivery partner"),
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
                            isNow -> Surface(shape = CircleShape, color = `in`.partpoint.core.ui.BrandColors.Orange, modifier = Modifier.size(34.dp)) {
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

/** How this order is settled, and whether it has been. */
@Composable
private fun SettlementCard(o: OrderDetail) {
    val shop = o.wholesaler?.businessName ?: "the shop"
    SectionCard {
        val (title, body) = when {
            o.settledAt != null -> "Settled" to "$shop has confirmed receiving ${rupees(o.totalPaise)}."
            o.collectedAt != null -> "Handed over on delivery" to "The delivery partner is passing ${rupees(o.totalPaise)} to $shop."
            o.paymentMethod == "on_delivery" -> "Settle on delivery" to "Hand ${rupees(o.collectPaise ?: o.totalPaise)} to the delivery partner when your parts arrive."
            else -> "Settle directly with the shop" to "Agree with $shop how you settle ${rupees(o.totalPaise)}. Nothing to hand to the delivery partner."
        }
        InfoRow(if (o.settledAt != null) Icons.Outlined.Check else Icons.Outlined.Handshake, "Settlement", title, detail = body)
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
                    Surface(shape = RoundedCornerShape(12.dp), color = `in`.partpoint.core.ui.BrandColors.OrangeSoft, modifier = Modifier.size(width = 52.dp, height = 60.dp)) {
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
                Text(if (rated > 0) "Your rating" else "Review this part", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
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

