package `in`.partpoint.app.sell

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AddAPhoto
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.app.shop.ProductDetail
import `in`.partpoint.app.shop.ShopApi
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.network.apiJson
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.ErrorText
import `in`.partpoint.core.ui.FormSection
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.LoadingViewModel
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.RemoteImage
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.ui.SectionCard
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import javax.inject.Inject

data class ProductFormData(
    /** id to "Displays › OLED" */
    val categories: List<Pair<String, String>>,
    val brands: List<Pair<String, String>>,
    /** Null when adding a new product. */
    val product: ProductDetail?,
)

@HiltViewModel
class ProductFormViewModel @Inject constructor(
    private val api: SellerApi,
    private val shop: ShopApi,
    private val photos: PhotoUploader,
    handle: SavedStateHandle,
) : LoadingViewModel<ProductFormData>() {
    private val id: String? = handle["id"]

    init {
        reload()
    }

    override suspend fun fetch(): ProductFormData = coroutineScope {
        val categories = async { shop.categories().items }
        val brands = async { shop.brands().items }
        val product = async { id?.let { api.product(it) } }
        ProductFormData(
            categories.await().flatMap { top -> if (top.children.isEmpty()) listOf(top.id to top.name) else top.children.map { it.id to "${top.name} › ${it.name}" } },
            brands.await().map { it.id to it.name },
            product.await(),
        )
    }

    /** The product exists after the first step, so a failed photo never adds it twice. Returns its id and how many photos failed. */
    suspend fun add(body: ProductBody, uris: List<Uri>): Pair<String, Int> {
        val product = apiCall { api.addProduct(body) }
        var failed = 0
        uris.forEach {
            try {
                photos.add(product.id, it)
            } catch (_: ApiException) {
                failed++
            }
        }
        return product.id to failed
    }

    suspend fun save(body: ProductBody) {
        // Empty optional fields are sent as null, so they are cleared and not just left as they were.
        val empty = listOf("brandId", "description", "partNumber").associateWith { JsonNull }
        val changes = JsonObject(empty + apiJson.encodeToJsonElement(ProductBody.serializer(), body).jsonObject)
        apiCall { api.updateProduct(checkNotNull(id), changes) }
    }
}

/** One type of a product (colour, size, quality) while it is being typed in. */
data class VariantDraft(val name: String = "", val rate: String = "", val mrp: String = "", val stock: String = "", val minOrder: String = "1") {
    fun problem(): String? = when {
        rate.isEmpty() || mrp.isEmpty() -> null // nothing wrong yet, just not finished
        else -> rateProblem(textToPaise(rate), textToPaise(mrp))
    }

    /** Null until everything needed is there. An unnamed single type is "Standard". */
    fun body(): VariantBody? {
        val ratePaise = textToPaise(rate)
        val mrpPaise = textToPaise(mrp)
        val stockQty = stock.toIntOrNull()
        val min = minOrder.toIntOrNull()
        if (rateProblem(ratePaise, mrpPaise) != null || stockQty == null || min == null || min < 1) return null
        return VariantBody(name.trim().ifEmpty { "Standard" }, mrpPaise!!, ratePaise!!, stockQty, min)
    }
}

@Composable
internal fun VariantFields(d: VariantDraft, onChange: (VariantDraft) -> Unit) {
    OutlinedTextField(d.name, { onChange(d.copy(name = it.take(80))) }, label = { Text("Type (optional)") }, placeholder = { Text("Black, 5000 mAh, Original") }, singleLine = true, modifier = Modifier.fillMaxWidth())
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        NumberField("Price (₹)", d.rate, Modifier.weight(1f), hint = "1650") { onChange(d.copy(rate = it)) }
        NumberField("List price (₹)", d.mrp, Modifier.weight(1f), hint = "2000") { onChange(d.copy(mrp = it)) }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        NumberField("Pieces in stock", d.stock, Modifier.weight(1f), decimal = false, hint = "50") { onChange(d.copy(stock = it)) }
        NumberField("Minimum order", d.minOrder, Modifier.weight(1f), decimal = false, hint = "1") { onChange(d.copy(minOrder = it)) }
    }
    Text("Prices are per piece. The list price is shown crossed out next to it.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    d.problem()?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProductFormScreen(onBack: () -> Unit, onAdded: (String) -> Unit, vm: ProductFormViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val editing = (state as? Load.Ready)?.data?.product != null
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (editing) "Edit product" else "Add product") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> ProductForm(s.data, vm, onBack, onAdded, Modifier.padding(padding))
        }
    }
}

@Composable
private fun ProductForm(data: ProductFormData, vm: ProductFormViewModel, onSaved: () -> Unit, onAdded: (String) -> Unit, modifier: Modifier) {
    val p = data.product
    val context = LocalContext.current
    var name by rememberSaveable { mutableStateOf(p?.name ?: "") }
    var category by rememberSaveable { mutableStateOf(p?.category?.id) }
    var brand by rememberSaveable { mutableStateOf(p?.brand?.id) }
    var description by rememberSaveable { mutableStateOf(p?.description ?: "") }
    var partNumber by rememberSaveable { mutableStateOf(p?.partNumber ?: "") }
    val variants = remember { mutableStateListOf(VariantDraft()) }
    val photos = remember { mutableStateListOf<Uri>() }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_PHOTOS)) { picked ->
        photos.addAll(picked.filter { it !in photos }.take(MAX_PHOTOS - photos.size))
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    val bodies = variants.map { it.body() }
    // Buyers tell types apart by name, so two of them cannot share one.
    val sameNames = bodies.filterNotNull().groupBy { it.name.lowercase() }.any { it.value.size > 1 }
    val ready = name.isNotBlank() && category != null && (p != null || (bodies.none { it == null } && !sameNames))

    fun save() {
        val body = ProductBody(
            categoryId = category ?: return,
            brandId = brand,
            name = name.trim(),
            description = description.trim().ifEmpty { null },
            partNumber = partNumber.trim().ifEmpty { null },
            variants = if (p == null) bodies.filterNotNull() else null,
        )
        scope.launch {
            busy = true
            error = null
            try {
                if (p != null) {
                    vm.save(body)
                    onSaved()
                } else {
                    val (id, failed) = vm.add(body, photos.toList())
                    if (failed > 0) android.widget.Toast.makeText(context, "The product is saved, but $failed photo${if (failed == 1) "" else "s"} could not be uploaded. Add them here.", android.widget.Toast.LENGTH_LONG).show()
                    onAdded(id)
                }
            } catch (e: ApiException) {
                error = e.message
            } finally {
                busy = false
            }
        }
    }

    Column(modifier.fillMaxSize().imePadding()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            FormSection("Product")
            OutlinedTextField(name, { name = it.take(150) }, label = { Text("Name, with the phone model") }, placeholder = { Text("Battery for Redmi Note 12") }, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth())
            Choice("Category", data.categories, category) { category = it }
            Choice("Brand (optional)", listOf("" to "No brand") + data.brands, brand ?: "") { brand = it.ifEmpty { null } }
            OutlinedTextField(description, { description = it.take(5000) }, label = { Text("Description (optional)") }, placeholder = { Text("Fits which models, quality, warranty") }, minLines = 3, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth())

            if (p == null) {
                FormSection("Photos")
                if (photos.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    photos.forEach { uri ->
                        Box {
                            RemoteImage(uri.toString(), Modifier.size(96.dp), corner = 14.dp)
                            FilledIconButton(onClick = { photos.remove(uri) }, enabled = !busy, modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(30.dp)) {
                                Icon(Icons.Outlined.Close, contentDescription = "Remove photo", modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
                if (photos.size < MAX_PHOTOS) SecondaryButton(onClick = { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, enabled = !busy) {
                    Icon(Icons.Outlined.AddAPhoto, null, modifier = Modifier.size(18.dp))
                    Text("  Add photos")
                }

                FormSection("Price and stock")
                variants.forEachIndexed { i, draft ->
                    SectionCard(
                        title = if (variants.size > 1) "Type ${i + 1}" else null,
                        action = if (variants.size > 1) ({ TextButton(onClick = { variants.removeAt(i) }) { Text("Remove") } }) else null,
                    ) { VariantFields(draft) { variants[i] = it } }
                }
                if (sameNames) Text("Give each type its own name.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                if (variants.size < 20) TextButton(onClick = { variants.add(VariantDraft()) }) { Text("Add another type (colour, size, quality)", color = MaterialTheme.colorScheme.onSurface) }
            }

            OutlinedTextField(partNumber, { partNumber = it.take(60) }, label = { Text("Part number (optional)") }, placeholder = { Text("BN5A") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        }
        Surface(tonalElevation = 3.dp, shadowElevation = 8.dp) {
            Column(Modifier.navigationBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ErrorText(error)
                PrimaryButton("Send for approval", onClick = ::save, enabled = ready, loading = busy)
                Text("Rabzo checks the product, then it goes on sale in your shop.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** A drop-down of (value, label) pairs. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Choice(label: String, options: List<Pair<String, String>>, value: String?, modifier: Modifier = Modifier, onChange: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = open, onExpandedChange = { open = it }, modifier = modifier) {
        OutlinedTextField(
            value = options.firstOrNull { it.first == value }?.second ?: "",
            onValueChange = {},
            readOnly = true,
            singleLine = true,
            label = { Text(label) },
            placeholder = { Text("Choose") },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = open) },
            modifier = Modifier.menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable).fillMaxWidth(),
        )
        ExposedDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (id, text) ->
                DropdownMenuItem(text = { Text(text) }, onClick = {
                    onChange(id)
                    open = false
                })
            }
        }
    }
}
