package `in`.partpoint.app.sell

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import `in`.partpoint.app.GeoPoint
import `in`.partpoint.app.shop.Items
import `in`.partpoint.app.shop.NamedRef
import `in`.partpoint.app.shop.OrderDetail
import `in`.partpoint.app.shop.OrderSummary
import `in`.partpoint.app.shop.Page
import `in`.partpoint.app.shop.PayLaterOverview
import `in`.partpoint.app.shop.ProductDetail
import `in`.partpoint.app.shop.ProductSummary
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import javax.inject.Singleton

// Mirrors the wholesaler side of backend catalog, orders, finance and paylater. A wholesaler owns
// the products in their shop; the admin approves them, and stock or rate rises on published ones.

@Serializable data class RejectBody(val reason: String)

@Serializable
data class VariantBody(val name: String, val mrpPaise: Long, val pricePaise: Long, val stockQty: Int, val minOrderQty: Int = 1)

@Serializable
data class ProductBody(
    val categoryId: String,
    val brandId: String? = null,
    val name: String,
    val description: String? = null,
    val partNumber: String? = null,
    /** Only when adding a product; types of an existing one are changed one by one. */
    val variants: List<VariantBody>? = null,
)

/** Only what changes is sent. [stockQty] is the new total, not the difference. */
@Serializable
data class VariantPatch(
    val stockQty: Int? = null,
    val pricePaise: Long? = null,
    val mrpPaise: Long? = null,
    val isActive: Boolean? = null,
)

/** A stock or rate change on a published product, waiting for the admin or decided. */
@Serializable
data class ChangeRequest(
    val id: String,
    val addStock: Int = 0,
    val newPricePaise: Long? = null,
    val newMrpPaise: Long? = null,
    val createdAt: String,
    val status: String,
    val reason: String? = null,
    val decidedAt: String? = null,
    val product: NamedRef,
    val variant: NamedRef,
)

@Serializable data class UploadRequest(val sizeBytes: Int, val contentType: String = "image/webp")
@Serializable data class SignedUpload(val url: String, val headers: Map<String, String> = emptyMap())
@Serializable data class UploadTicket(val objectKey: String, val upload: SignedUpload)
@Serializable data class AttachImage(val objectKey: String)
@Serializable data class NoteBody(val note: String? = null)

@Serializable
data class Balance(
    val deliveredOrders: Int = 0,
    /** Only for old orders that went through Rabzo: what Rabzo still sends the wholesaler. */
    val owedPaise: Long = 0,
    val paidPaise: Long = 0,
    val balancePaise: Long = 0,
    /** Rabzo's share of delivered orders, what the wholesaler sent, and what is left. */
    val commissionOwedPaise: Long = 0,
    val commissionReceivedPaise: Long = 0,
    val commissionDuePaise: Long = 0,
)

@Serializable data class Payout(val id: String, val amountPaise: Long, val reference: String? = null, val paidAt: String)
@Serializable data class Receipt(val id: String, val amountPaise: Long, val reference: String? = null, val receivedAt: String)

/** A delivered order whose money has not reached the wholesaler yet. [rider] is set when the rider has them. */
@Serializable
data class ToReceive(val orderId: String, val orderNumber: String, val retailer: String, val rider: String? = null, val amountPaise: Long, val deliveredAt: String)

@Serializable
data class FinanceView(
    val balance: Balance? = null,
    val payouts: List<Payout> = emptyList(),
    val receipts: List<Receipt> = emptyList(),
    val toReceive: List<ToReceive> = emptyList(),
)

/** What a retailer settled on a Settle Later order. [method]: cash, upi, bank_transfer, cheque or other. */
@Serializable
data class ReceivedBody(val amountPaise: Long, val method: String, val reference: String? = null, val idempotencyKey: String)

@Serializable data class SoldProduct(val name: String, val variant: String, val qty: Int, val salesPaise: Long)
@Serializable data class SalesReport(val deliveredOrders: Int = 0, val netPaise: Long = 0, val products: List<SoldProduct> = emptyList())

@Serializable data class LocationBody(val latitude: Double, val longitude: Double)
@Serializable
data class SellerProfile(
    val businessName: String = "",
    val addressLine: String = "",
    val city: String = "",
    val pincode: String = "",
    val latitude: Double? = null,
    val longitude: Double? = null,
) {
    val location get() = if (latitude != null && longitude != null) GeoPoint(latitude, longitude) else null
}
@Serializable data class SellerMe(val id: String, val profile: SellerProfile? = null)

interface SellerApi {
    @GET("v1/me") suspend fun me(): SellerMe
    @PUT("v1/me/shop-location") suspend fun setLocation(@Body body: LocationBody): SellerMe

    // ---- the shop's own products
    @GET("v1/wholesaler/products")
    suspend fun products(
        @Query("q") q: String? = null,
        @Query("status") status: String? = null,
        @Query("stock") stock: String? = null,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 30,
    ): Page<ProductSummary>

    @POST("v1/wholesaler/products") suspend fun addProduct(@Body body: ProductBody): ProductDetail
    @GET("v1/wholesaler/products/{id}") suspend fun product(@Path("id") id: String): ProductDetail
    @PATCH("v1/wholesaler/products/{id}") suspend fun updateProduct(@Path("id") id: String, @Body body: JsonObject): ProductDetail
    @POST("v1/wholesaler/products/{id}/variants") suspend fun addVariant(@Path("id") id: String, @Body body: VariantBody): ProductDetail
    @PATCH("v1/wholesaler/products/variants/{variantId}") suspend fun updateVariant(@Path("variantId") variantId: String, @Body body: VariantPatch): ProductDetail
    @GET("v1/wholesaler/products/changes") suspend fun changes(@Query("status") status: String): Items<ChangeRequest>

    @POST("v1/wholesaler/products/{id}/images/upload-url") suspend fun imageUpload(@Path("id") id: String, @Body body: UploadRequest): UploadTicket
    @POST("v1/wholesaler/products/{id}/images") suspend fun attachImage(@Path("id") id: String, @Body body: AttachImage): ProductDetail
    @DELETE("v1/wholesaler/products/{id}/images/{imageId}") suspend fun removeImage(@Path("id") id: String, @Path("imageId") imageId: String): ProductDetail

    // ---- orders
    @GET("v1/wholesaler/orders")
    suspend fun orders(@Query("q") q: String? = null, @Query("scope") scope: String? = null, @Query("cursor") cursor: String? = null, @Query("limit") limit: Int = 50): Page<OrderSummary>

    @GET("v1/wholesaler/orders/{id}") suspend fun order(@Path("id") id: String): OrderDetail
    @POST("v1/wholesaler/orders/{id}/accept") suspend fun accept(@Path("id") id: String): OrderDetail
    @GET("v1/wholesaler/replacements") suspend fun replacements(@Query("status") status: String? = null): `in`.partpoint.app.shop.Items<`in`.partpoint.app.shop.Replacement>
    @POST("v1/wholesaler/replacements/{id}/approve") suspend fun approveReplacement(@Path("id") id: String, @Body body: NoteBody): `in`.partpoint.app.shop.Replacement
    @POST("v1/wholesaler/replacements/{id}/reject") suspend fun rejectReplacement(@Path("id") id: String, @Body body: NoteBody): `in`.partpoint.app.shop.Replacement
    @POST("v1/wholesaler/orders/{id}/pack") suspend fun pack(@Path("id") id: String): OrderDetail
    /** The shop cannot take the order: it ends, the stock goes back and the retailer is told why. */
    @POST("v1/wholesaler/orders/{id}/reject") suspend fun reject(@Path("id") id: String, @Body body: RejectBody): OrderDetail
    /** The wholesaler has the money for this order, from the rider or the retailer. */
    @POST("v1/wholesaler/orders/{id}/settled") suspend fun settled(@Path("id") id: String): OrderDetail

    // ---- money
    @GET("v1/wholesaler/finance") suspend fun finance(): FinanceView
    @GET("v1/wholesaler/reports/sales") suspend fun sales(@Query("from") from: String, @Query("to") to: String, @Query("format") format: String = "json"): SalesReport
    @GET("v1/wholesaler/pay-later") suspend fun payLater(@Query("state") state: String): PayLaterOverview
    @POST("v1/wholesaler/pay-later/bills/{id}/payments") suspend fun recordReceived(@Path("id") orderId: String, @Body body: ReceivedBody)
}

@Module
@InstallIn(SingletonComponent::class)
object SellerModule {
    @Provides
    @Singleton
    fun sellerApi(retrofit: Retrofit): SellerApi = retrofit.create(SellerApi::class.java)
}
