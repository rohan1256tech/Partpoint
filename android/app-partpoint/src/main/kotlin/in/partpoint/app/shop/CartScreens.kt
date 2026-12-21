package `in`.partpoint.app.shop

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
import `in`.partpoint.core.ui.SecondaryButton
import androidx.compose.foundation.layout.imePadding
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingViewModel
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.LocalOffer
import androidx.compose.material.icons.outlined.Receipt
import androidx.compose.foundation.layout.Box
import androidx.compose.material.icons.outlined.ShoppingCart
import androidx.compose.material.icons.outlined.Storefront
import androidx.lifecycle.SavedStateHandle
import `in`.partpoint.app.GeoPoint
import `in`.partpoint.app.ShopLocationField
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.ErrorText
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.QtyStepper
import `in`.partpoint.core.ui.RemoteImage
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.points
import `in`.partpoint.core.ui.partIcon
import androidx.compose.foundation.clickable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.UUID
import javax.inject.Inject

@HiltViewModel
class CartViewModel @Inject constructor(val store: CartStore) : ViewModel() {
    private val _loaded = MutableStateFlow(false)
    val loaded: StateFlow<Boolean> = _loaded.asStateFlow()
    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing.asStateFlow()
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    init {
        refresh(false)
    }

    fun refresh(pull: Boolean = true) = act(pull) { store.refresh() }
    /** Stock and rates move while the cart is open. */
    fun refreshQuietly() = viewModelScope.launch { runCatching { store.refresh() } }
    fun setQty(variantId: String, qty: Int) = act { store.setQty(variantId, qty) }
    fun remove(variantId: String) = act { store.remove(variantId) }
    fun dismissError() {
        _error.value = null
    }

    private fun act(pull: Boolean = false, block: suspend () -> Unit) = viewModelScope.launch {
        if (pull) _refreshing.value = true
        try {
            block()
        } catch (e: ApiException) {
            _error.value = e.message
        } finally {
            _loaded.value = true
            _refreshing.value = false
        }
    }
}

private fun issueText(line: CartLine): String? = when (line.issue) {
    "UNAVAILABLE" -> "No longer available. Remove it to continue."
    "OUT_OF_STOCK" -> if (line.stockQty > 0) "Only ${line.stockQty} left. Lower the quantity." else "Out of stock. Remove it to continue."
    "BELOW_MIN_QTY" -> "Minimum order is ${line.minOrderQty}."
    else -> null
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CartScreen(onBrowse: () -> Unit, onProduct: (String) -> Unit, onShop: (String) -> Unit, onCheckout: (shopId: String) -> Unit, vm: CartViewModel = hiltViewModel()) {
    val cart by vm.store.cart.collectAsStateWithLifecycle()
    val loaded by vm.loaded.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val error by vm.error.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 30_000) { vm.refreshQuietly() }
    LaunchedEffect(error) {
        error?.let {
            snackbar.showSnackbar(it)
            vm.dismissError()
        }
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text(if (cart.itemCount > 0) "Cart (${cart.itemCount})" else "Cart") }) },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        when {
            !loaded -> LoadingScreen()
            cart.lines.isEmpty() -> Column(Modifier.padding(padding)) {
                MessageState(Icons.Outlined.ShoppingCart, "Your cart is empty", "Visit a wholesaler's shop and add the parts you need.", "Visit the shops" to onBrowse)
            }
            else -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.refresh() }, modifier = Modifier.padding(padding)) {
                LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxSize()) {
                    if (cart.shops.size > 1) {
                        item { NoticeBanner("Your cart has parts from ${cart.shops.size} shops. Each shop gets its own order.") }
                    }
                    cart.shops.forEach { shop ->
                        item(key = "head-" + shop.id) { ShopHeading(shop, onShop) }
                        items(cart.lines.filter { it.shopId == shop.id }, key = { it.variantId }) { line -> LineCard(line, vm, onProduct) }
                        item(key = "foot-" + shop.id) { ShopFooter(shop, cart.minOrderPaise, onShop) { onCheckout(shop.id) } }
                    }
                    // Old items whose shop is gone can only be removed.
                    items(cart.lines.filter { l -> cart.shops.none { it.id == l.shopId } }, key = { it.variantId }) { line -> LineCard(line, vm, onProduct) }
                }
            }
        }
    }
}

/** Whose shop the parts below come from. */
@Composable
private fun ShopHeading(shop: CartShop, onShop: (String) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "Visit the shop") { onShop(shop.id) }.padding(top = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Storefront, null, tint = `in`.partpoint.core.ui.BrandColors.Orange, modifier = Modifier.size(22.dp))
        Text(shop.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp).weight(1f))
        Text("Add more", style = MaterialTheme.typography.labelLarge)
    }
}

/** One shop's total, how far it is from the smallest order, and its own checkout. */
@Composable
private fun ShopFooter(shop: CartShop, minOrderPaise: Long, onShop: (String) -> Unit, onCheckout: () -> Unit) {
    SectionCard(highlight = shop.belowMinOrder) {
        BillRow("Total from this shop", points(shop.subtotalPaise), emphasis = true)
        if (shop.belowMinOrder) {
            androidx.compose.material3.LinearProgressIndicator(
                progress = { (shop.subtotalPaise.toFloat() / minOrderPaise.coerceAtLeast(1)).coerceIn(0f, 1f) },
                color = `in`.partpoint.core.ui.BrandColors.Green,
                trackColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth().height(8.dp),
            )
            Text(
                "Add ${points((minOrderPaise - shop.subtotalPaise).coerceAtLeast(0))} more from this shop. The smallest order is ${points(minOrderPaise)} per shop.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            SecondaryButton(onClick = { onShop(shop.id) }, modifier = Modifier.fillMaxWidth()) { Text("Add more parts") }
        } else {
            if (!shop.canCheckout) Text("Fix the items marked above to continue.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            PrimaryButton("Order from ${shop.name}", onClick = onCheckout, enabled = shop.canCheckout)
        }
    }
}

@Composable
private fun LineCard(line: CartLine, vm: CartViewModel, onProduct: (String) -> Unit) {
    Card(
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(
            1.dp,
            if (issueText(line) != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
        ),
    ) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.Top) {
            RemoteImage(line.thumbnailUrl, Modifier.size(76.dp), corner = 14.dp, fallback = partIcon(line.productName))
            Column(Modifier.padding(start = 12.dp).weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.Top) {
                    Text(
                        line.productName,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f).clickable(role = Role.Button) { onProduct(line.productId) },
                    )
                    IconButton(onClick = { vm.remove(line.variantId) }, modifier = Modifier.size(32.dp)) {
                        Icon(Icons.Outlined.Delete, contentDescription = "Remove ${line.productName}", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Text("${line.variantName} · ${points(line.unitPricePaise)} each", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                issueText(line)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 4.dp)) {
                    QtyStepper(line.qty, { vm.setQty(line.variantId, it) }, min = line.minOrderQty.coerceAtLeast(1), max = line.stockQty.coerceAtLeast(line.qty))
                    Spacer(Modifier.weight(1f))
                    Text(points(line.lineTotalPaise), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
private fun CouponBox(applied: String?, cart: Cart, apply: (String?) -> Unit) {
    var code by rememberSaveable { mutableStateOf(applied ?: "") }
    SectionCard(title = "Offers and coupons", icon = Icons.Outlined.LocalOffer) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = code,
                onValueChange = { code = it.uppercase().filter { c -> c.isLetterOrDigit() }.take(20) },
                label = { Text("Coupon code") }, placeholder = { Text("WELCOME10") },
                leadingIcon = { Icon(Icons.Outlined.LocalOffer, null) },
                singleLine = true,
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                modifier = Modifier.weight(1f),
            )
            if (cart.coupon != null) {
                TextButton(onClick = {
                    code = ""
                    apply(null)
                }) { Text("Remove") }
            } else {
                TextButton(onClick = { apply(code) }, enabled = code.length >= 3) { Text("Apply") }
            }
        }
        when {
            cart.coupon != null -> NoticeBanner("You save ${points(cart.coupon.discountPaise)} on this order.", title = "${cart.coupon.code} applied", tone = Tone.Success)
            cart.couponError != null && applied != null -> Text(cart.couponError, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun Totals(cart: Cart) {
    SectionCard(title = "Points summary", icon = Icons.Outlined.Receipt) {
        BillRow("Items (${cart.itemCount})", points(cart.subtotalPaise))
        if (cart.discountPaise > 0) BillRow("Coupon discount", "−" + points(cart.discountPaise), valueColor = SavingGreen)
        BillRow("Delivery", if (cart.deliveryFeePaise == 0L) "Free" else points(cart.deliveryFeePaise), valueColor = if (cart.deliveryFeePaise == 0L) SavingGreen else androidx.compose.ui.graphics.Color.Unspecified)
        CardDivider()
        BillRow("Total", points(cart.totalPaise), emphasis = true)
    }
}

// ------------------------------------------------------------------------------------- checkout

/** One shop's part of the cart. [later] is null when Settle Later could not be checked; the other ways still work. */
data class CheckoutData(val shop: CartShop, val cart: Cart, val addresses: List<Address>, val later: PayLaterQuote?, val coupon: String? = null)

/** How the order is settled. Nothing is taken inside the app. */
enum class Settle(val wire: String) { ON_DELIVERY("on_delivery"), DIRECT("normal"), LATER("pay_later") }


@HiltViewModel
class CheckoutViewModel @Inject constructor(private val api: ShopApi, private val store: CartStore, handle: SavedStateHandle) : LoadingViewModel<CheckoutData>() {
    private val shopId: String = checkNotNull(handle["shopId"])

    /** One key per checkout screen: a retry after a timeout returns the same order, never a second one. */
    private val idempotencyKey = "android-${UUID.randomUUID()}"
    private var coupon: String? = null

    init {
        reload()
    }

    override suspend fun fetch(): CheckoutData = coroutineScope {
        val cart = async { api.cart(coupon, shopId) }
        val addresses = async { api.addresses().items }
        val later = async { quote() }
        val c = cart.await()
        val shop = c.shops.firstOrNull() ?: throw ApiException.Http(404, "CART_EMPTY", "Nothing from this shop is in your cart any more.")
        CheckoutData(shop, c, addresses.await(), later.await(), coupon)
    }

    private suspend fun quote(): PayLaterQuote? = try {
        apiCall { api.payLaterQuote(shopId, coupon) }
    } catch (_: ApiException) {
        null
    }

    fun applyCoupon(code: String?) {
        coupon = code?.trim()?.uppercase()?.ifEmpty { null }
        reload()
    }

    /** Sends the order to the shop; returns it for the confirmation screen. */
    suspend fun place(addressId: String, settle: Settle, payLaterDays: Int?): PlacedOrder {
        val body = PlaceOrderBody(shopId, addressId, idempotencyKey, coupon, settle.wire, payLaterDays.takeIf { settle == Settle.LATER })
        val placed = apiCall { api.placeOrder(body) }
        runCatching { store.refresh() } // parts from other shops stay in the cart
        return placed.orders.first()
    }

    suspend fun addAddress(input: AddressInput): Address {
        val a = apiCall { api.addAddress(input) }
        update { it.copy(addresses = it.addresses + a) }
        return a
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CheckoutScreen(onBack: () -> Unit, onPlaced: (PlacedOrder, shopName: String) -> Unit, vm: CheckoutViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var wanted by rememberSaveable { mutableStateOf<Settle?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text((state as? Load.Ready)?.data?.shop?.let { "Order from ${it.name}" } ?: "Checkout", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> `in`.partpoint.core.ui.ErrorState(s.message) { vm.reload() }
            is Load.Ready -> {
                val addresses = s.data.addresses
                val cart = s.data.cart
                val shop = s.data.shop
                val laterDays = s.data.later?.takeIf { it.allowed }?.dueDays
                val possible = buildSet {
                    add(Settle.DIRECT)
                    if (shop.onDelivery) add(Settle.ON_DELIVERY)
                    if (laterDays != null) add(Settle.LATER)
                }
                // Until the retailer chooses: on delivery where the shop allows it, else directly.
                val settle = wanted?.takeIf { it in possible } ?: if (shop.onDelivery) Settle.ON_DELIVERY else Settle.DIRECT
                LaunchedEffect(addresses) { if (selected == null) selected = (addresses.firstOrNull { it.isDefault } ?: addresses.firstOrNull())?.id }
                Column(Modifier.padding(padding).fillMaxSize().imePadding()) {
                    LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        item { CheckoutStep(1, "Deliver to") }
                        items(addresses, key = { it.id }) { a ->
                            val on = a.id == selected
                            Surface(
                                shape = RoundedCornerShape(18.dp),
                                color = if (on) `in`.partpoint.core.ui.BrandColors.OrangeSoft.copy(alpha = 0.45f) else MaterialTheme.colorScheme.surface,
                                border = androidx.compose.foundation.BorderStroke(
                                    if (on) 2.dp else 1.dp,
                                    if (on) `in`.partpoint.core.ui.BrandColors.Orange else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
                                ),
                                modifier = Modifier.fillMaxWidth().selectable(selected = on, role = Role.RadioButton) { selected = a.id },
                            ) {
                                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                                    RadioButton(selected = on, onClick = null)
                                    Column(Modifier.padding(start = 8.dp)) {
                                        Text("${a.label} · ${a.contactName}", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                                        Text(a.oneLine(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        Text(a.contactPhone, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                        }
                        item {
                            if (adding || addresses.isEmpty()) {
                                AddressForm(
                                    onSave = { input ->
                                        val a = vm.addAddress(input)
                                        selected = a.id
                                        adding = false
                                    },
                                    onCancel = if (addresses.isEmpty()) null else ({ adding = false }),
                                )
                            } else {
                                SecondaryButton(onClick = { adding = true }) { Text("Add a new address") }
                            }
                        }
                        item { CheckoutStep(2, "Order summary") }
                        item { CouponBox(s.data.coupon, cart, vm::applyCoupon) }
                        item { Totals(cart) }
                        item {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                CheckoutStep(3, "How do you want to settle?")
                                if (shop.onDelivery) {
                                    SettleChoice("Settle on delivery", "Hand ${points(cart.totalPaise)} to the delivery partner when your parts arrive. They pass it to ${shop.name}.", selected = settle == Settle.ON_DELIVERY, enabled = true) { wanted = Settle.ON_DELIVERY }
                                }
                                SettleChoice("Settle directly with the shop", "You and ${shop.name} agree how. Nothing to hand to the delivery partner.", selected = settle == Settle.DIRECT, enabled = true) { wanted = Settle.DIRECT }
                                val later = s.data.later
                                // Shops this retailer has no such agreement with don't need the choice at all.
                                if (laterDays != null || later?.reason != null) {
                                    SettleChoice(
                                        "Settle later",
                                        if (laterDays != null) "Settle with ${shop.name} within $laterDays days of delivery." else later?.reason.orEmpty(),
                                        selected = settle == Settle.LATER,
                                        enabled = laterDays != null,
                                    ) { wanted = Settle.LATER }
                                }
                            }
                        }
                    }
                    Surface(tonalElevation = 3.dp, shadowElevation = 8.dp) {
                        Column(Modifier.navigationBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            ErrorText(error)
                            PrimaryButton(
                                "Send order · ${points(cart.totalPaise)}",
                                enabled = selected != null && cart.canCheckout,
                                loading = busy,
                                onClick = {
                                    val addressId = selected ?: return@PrimaryButton
                                    scope.launch {
                                        busy = true
                                        error = null
                                        try {
                                            onPlaced(vm.place(addressId, settle, laterDays), shop.name)
                                        } catch (e: ApiException) {
                                            error = e.message
                                            // What the shop offers, its stock or its rates changed: show the current ones.
                                            if (e is ApiException.Http && e.status in 400..499) vm.reload()
                                        } finally {
                                            busy = false
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

private val PINCODE = Regex("^[1-9]\\d{5}$")

/** Add or edit an address. [onSave] throws [ApiException] to show the server's message. */
@Composable
fun AddressForm(initial: Address? = null, onSave: suspend (AddressInput) -> Unit, onCancel: (() -> Unit)?) {
    var label by rememberSaveable { mutableStateOf(initial?.label ?: "Shop") }
    var name by rememberSaveable { mutableStateOf(initial?.contactName ?: "") }
    var phone by rememberSaveable { mutableStateOf(initial?.contactPhone?.removePrefix("+91") ?: "") }
    var line1 by rememberSaveable { mutableStateOf(initial?.line1 ?: "") }
    var landmark by rememberSaveable { mutableStateOf(initial?.landmark ?: "") }
    var city by rememberSaveable { mutableStateOf(initial?.city ?: "") }
    var stateName by rememberSaveable { mutableStateOf(initial?.state ?: "Maharashtra") }
    var pincode by rememberSaveable { mutableStateOf(initial?.pincode ?: "") }
    // Only a place found just now is sent; the server keeps the saved one while the address stays the same.
    var located by remember { mutableStateOf<GeoPoint?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val phoneOk = `in`.partpoint.core.auth.PhoneNumber.normalize(phone) != null
    val valid = name.isNotBlank() && phoneOk && line1.isNotBlank() && city.isNotBlank() && stateName.isNotBlank() && PINCODE.matches(pincode)

    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (initial == null) "New address" else "Edit address", style = MaterialTheme.typography.titleSmall)
            Field("Label", label, hint = "Shop, Godown") { label = it.take(30) }
            Field("Contact name", name, KeyboardCapitalization.Words, hint = "Ravi Sharma") { name = it }
            Field("Mobile number", phone, hint = "98765 43210", keyboard = androidx.compose.ui.text.input.KeyboardType.Phone, error = if (phone.isNotEmpty() && !phoneOk) "Enter a 10-digit mobile number" else null) { phone = it.filter { c -> c.isDigit() }.take(10) }
            Field("Shop no., building, street", line1, hint = "Shop 4, Main Road") { line1 = it }
            Field("Landmark (optional)", landmark, hint = "Opposite the bus stand") { landmark = it }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Field("City", city, KeyboardCapitalization.Words, hint = "Nashik", modifier = Modifier.weight(1f)) { city = it }
                Field("PIN code", pincode, hint = "422001", keyboard = androidx.compose.ui.text.input.KeyboardType.Number, modifier = Modifier.weight(1f), error = if (pincode.isNotEmpty() && !PINCODE.matches(pincode)) "6 digits" else null) {
                    pincode = it.filter { c -> c.isDigit() }.take(6)
                }
            }
            Field("State", stateName, KeyboardCapitalization.Words, hint = "Maharashtra") { stateName = it }
            ShopLocationField(located ?: initial?.takeIf { it.hasLocation && it.line1 == line1.trim() && it.city == city.trim() && it.pincode == pincode }?.let { GeoPoint(it.latitude ?: 0.0, it.longitude ?: 0.0) }) { located = it }
            ErrorText(error)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (onCancel != null) SecondaryButton(onClick = onCancel) { Text("Cancel") }
                Button(
                    enabled = valid && !busy,
                    onClick = {
                        scope.launch {
                            busy = true
                            error = null
                            try {
                                onSave(
                                    AddressInput(
                                        label = label.trim().ifEmpty { "Shop" },
                                        contactName = name.trim(),
                                        contactPhone = phone,
                                        line1 = line1.trim(),
                                        landmark = landmark.trim().ifEmpty { null },
                                        city = city.trim(),
                                        state = stateName.trim(),
                                        pincode = pincode,
                                        latitude = located?.latitude,
                                        longitude = located?.longitude,
                                        isDefault = initial?.isDefault ?: false,
                                    ),
                                )
                            } catch (e: ApiException) {
                                error = e.message
                            } finally {
                                busy = false
                            }
                        }
                    },
                ) { Text("Save address") }
            }
        }
    }
}

@Composable
private fun Field(
    label: String,
    value: String,
    capitalization: KeyboardCapitalization = KeyboardCapitalization.Sentences,
    keyboard: androidx.compose.ui.text.input.KeyboardType = androidx.compose.ui.text.input.KeyboardType.Text,
    modifier: Modifier = Modifier.fillMaxWidth(),
    error: String? = null,
    hint: String? = null,
    onChange: (String) -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        placeholder = hint?.let { { Text(it) } },
        singleLine = true,
        isError = error != null,
        supportingText = error?.let { { Text(it) } },
        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = capitalization, keyboardType = keyboard),
        modifier = modifier,
    )
}

/** Shown after placing the order. */
@Composable
fun OrderPlacedScreen(orderNumber: String, totalPaise: Long, shopName: String, onViewOrder: () -> Unit, onContinue: () -> Unit) {
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Surface(shape = androidx.compose.foundation.shape.CircleShape, color = SavingGreen.copy(alpha = 0.14f)) {
                Icon(Icons.Outlined.CheckCircle, null, tint = SavingGreen, modifier = Modifier.padding(18.dp).size(64.dp))
            }
            Text("Order sent to $shopName", textAlign = androidx.compose.ui.text.style.TextAlign.Center, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(top = 20.dp))
            Text(
                "$orderNumber · ${points(totalPaise)}",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(top = 6.dp),
            )
            Text(
                "The shop will accept your order and pack it. We tell you at every step, and you get a delivery code when it is on the way.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                modifier = Modifier.padding(top = 10.dp),
            )
            Spacer(Modifier.height(28.dp))
            PrimaryButton("Track my order", onClick = onViewOrder)
            TextButton(onClick = onContinue) { Text("Back to the shops") }
        }
    }
}

/** A numbered step heading on the checkout page. */
@Composable
private fun CheckoutStep(n: Int, title: String) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = if (n > 1) 8.dp else 0.dp)) {
        Surface(shape = androidx.compose.foundation.shape.CircleShape, color = `in`.partpoint.core.ui.BrandColors.Ink, modifier = Modifier.size(26.dp)) {
            Box(contentAlignment = Alignment.Center) {
                Text("$n", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = `in`.partpoint.core.ui.BrandColors.Orange)
            }
        }
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 10.dp))
    }
}
