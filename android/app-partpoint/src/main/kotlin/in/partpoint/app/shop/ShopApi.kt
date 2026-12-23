package `in`.partpoint.app.shop

import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query

// Models mirror backend/src/modules (catalog, orders, addresses, marketing, reviews). Money is integer paise.

@Serializable data class Page<T>(val items: List<T>, val nextCursor: String? = null)
@Serializable data class Items<T>(val items: List<T>)

@Serializable data class Category(val id: String, val name: String, val slug: String, val imageUrl: String? = null, val children: List<Category> = emptyList())
@Serializable data class Brand(val id: String, val name: String, val slug: String, val logoUrl: String? = null)
@Serializable data class Banner(val id: String, val title: String, val imageUrl: String, val linkType: String = "none", val linkValue: String? = null)

/** The wholesaler's shop an order was placed with. */
@Serializable data class WholesalerRef(val id: String, val businessName: String)

/** A wholesaler's shop, as the retailer sees it in the list (backend Shop). */
@Serializable
data class Shop(
    val id: String,
    val name: String,
    val city: String,
    val state: String = "",
    val productCount: Int = 0,
    val photos: List<String> = emptyList(),
    /** From the retailer's default address; null until both have a location. */
    val distanceKm: Double? = null,
    /** The admin paired the two, so the order can be settled on delivery. */
    val paired: Boolean = false,
)

@Serializable data class ShopRef(val id: String, val name: String, val city: String = "")

@Serializable
data class ProductSummary(
    val id: String,
    val name: String,
    val partNumber: String? = null,
    val brandName: String? = null,
    val categoryName: String? = null,
    val minPricePaise: Long? = null,
    val mrpPaise: Long? = null,
    val totalStock: Int = 0,
    val thumbnailUrl: String? = null,
    val ratingAvg: Double = 0.0,
    val ratingCount: Int = 0,
    val shop: ShopRef? = null,
    /** draft | pending | active | hidden | blocked (the seller sees all of them; buyers only active). */
    val status: String = "active",
    val statusReason: String? = null,
    /** Wholesaler only: stock or rate changes waiting for approval. */
    val pendingChanges: Int = 0,
)

@Serializable data class Slab(val minQty: Int, val pricePaise: Long)

@Serializable
data class Variant(
    val id: String,
    val name: String,
    val sku: String? = null,
    val mrpPaise: Long,
    val pricePaise: Long,
    val stockQty: Int,
    val minOrderQty: Int = 1,
    val isActive: Boolean = true,
    val slabs: List<Slab> = emptyList(),
    /** Wholesaler only: what is waiting for the admin. */
    val pendingChange: PendingChange? = null,
) {
    /** The unit price that applies at [qty]: the best bulk slab reached, else the base price. */
    fun unitPriceAt(qty: Int): Long = slabs.filter { qty >= it.minQty }.minOfOrNull { it.pricePaise } ?: pricePaise
}

/** Stock to add and new rates that wait for approval on a published variant. */
@Serializable data class PendingChange(val id: String, val addStock: Int = 0, val newPricePaise: Long? = null, val newMrpPaise: Long? = null, val createdAt: String)

@Serializable data class NamedRef(val id: String, val name: String)
@Serializable data class ProductImage(val id: String, val url: String, val sortOrder: Int = 0)

@Serializable
data class ProductDetail(
    val id: String,
    val name: String,
    val description: String? = null,
    val partNumber: String? = null,
    val status: String = "active",
    val statusReason: String? = null,
    val ratingAvg: Double = 0.0,
    val ratingCount: Int = 0,
    val shop: ShopRef? = null,
    val category: NamedRef,
    val brand: NamedRef? = null,
    val images: List<ProductImage> = emptyList(),
    val variants: List<Variant> = emptyList(),
)

@Serializable
data class CartLine(
    val shopId: String? = null,
    val shopName: String = "",
    val variantId: String,
    val productId: String,
    val productName: String,
    val variantName: String,
    val thumbnailUrl: String? = null,
    val qty: Int,
    val unitPricePaise: Long,
    val mrpPaise: Long,
    val lineTotalPaise: Long,
    val minOrderQty: Int = 1,
    val stockQty: Int,
    /** UNAVAILABLE | BELOW_MIN_QTY | OUT_OF_STOCK */
    val issue: String? = null,
)

/** The part of the cart that belongs to one shop. Each shop is ordered from separately. */
@Serializable
data class CartShop(
    val id: String,
    val name: String,
    val itemCount: Int,
    val subtotalPaise: Long,
    val belowMinOrder: Boolean = false,
    val canCheckout: Boolean = false,
    val onDelivery: Boolean = false,
)

@Serializable data class AppliedCoupon(val code: String, val discountPaise: Long)

@Serializable
data class Cart(
    val lines: List<CartLine> = emptyList(),
    val shops: List<CartShop> = emptyList(),
    val itemCount: Int = 0,
    val subtotalPaise: Long = 0,
    val discountPaise: Long = 0,
    val deliveryFeePaise: Long = 0,
    val totalPaise: Long = 0,
    val coupon: AppliedCoupon? = null,
    val couponError: String? = null,
    val minOrderPaise: Long = 0,
    val belowMinOrder: Boolean = false,
    val canCheckout: Boolean = false,
)

@Serializable data class QtyBody(val qty: Int)

@Serializable
data class Address(
    val id: String,
    val label: String,
    val contactName: String,
    val contactPhone: String,
    val line1: String,
    val line2: String? = null,
    val landmark: String? = null,
    val city: String,
    val state: String,
    val pincode: String,
    val latitude: Double? = null,
    val longitude: Double? = null,
    val isDefault: Boolean = false,
) {
    val hasLocation get() = latitude != null && longitude != null
    fun oneLine() = listOfNotNull(line1, line2, landmark).joinToString(", ") + ", $city $pincode"
}

@Serializable
data class AddressInput(
    val label: String,
    val contactName: String,
    val contactPhone: String,
    val line1: String,
    val line2: String? = null,
    val landmark: String? = null,
    val city: String,
    val state: String,
    val pincode: String,
    /** Left out = keep what is saved (the server drops it when the address itself changes). */
    val latitude: Double? = null,
    val longitude: Double? = null,
    val isDefault: Boolean = false,
)

@Serializable data class PlaceOrderBody(
    val shopId: String,
    val addressId: String,
    val idempotencyKey: String,
    val couponCode: String? = null,
    /** normal = settle with the shop; on_delivery; pay_later needs [payLaterDays], the days the retailer was shown. */
    val paymentMethod: String = "normal",
    val payLaterDays: Int? = null,
)

@Serializable data class RetailerRef(val id: String, val shopName: String)

@Serializable
data class OrderSummary(
    val id: String,
    val orderNumber: String,
    val status: String,
    val totalPaise: Long,
    val itemCount: Int,
    val paymentMethod: String = "normal",
    val wholesaler: WholesalerRef? = null,
    val retailer: RetailerRef? = null,
    /** 'wholesaler' = the shop could not take the order. */
    val cancelledBy: String? = null,
    val createdAt: String,
)

/** The reply to placing an order (backend PlacedOrders). */
@Serializable data class PlacedOrder(val id: String, val orderNumber: String, val totalPaise: Long)

@Serializable data class PlacedOrders(val checkoutId: String, val totalPaise: Long, val orders: List<PlacedOrder>)

@Serializable
data class OrderItem(
    val id: String = "",
    val productId: String,
    val variantId: String,
    val productName: String,
    val variantName: String,
    val qty: Int,
    val unitPricePaise: Long,
    val lineTotalPaise: Long,
)

@Serializable data class TimelineEvent(val status: String, val note: String? = null, val at: String)
@Serializable data class PersonRef(val id: String, val name: String, val phone: String? = null)

/** Where the parcel is collected, with the shop's phone. */
@Serializable
data class Pickup(val businessName: String, val addressLine: String = "", val city: String = "", val pincode: String = "", val phone: String? = null) {
    fun oneLine() = listOf(addressLine, "$city $pincode".trim()).filter { it.isNotBlank() }.joinToString(", ")
}

/** Where the order goes. */
@Serializable
data class OrderAddress(
    val contactName: String? = null,
    val contactPhone: String? = null,
    val line1: String? = null,
    val line2: String? = null,
    val landmark: String? = null,
    val city: String,
    val state: String,
    val pincode: String,
)

@Serializable
data class OrderDetail(
    val id: String,
    val paymentMethod: String = "normal",
    val payLater: PayLaterStatus? = null,
    val orderNumber: String,
    val status: String,
    val totalPaise: Long,
    val subtotalPaise: Long,
    val discountPaise: Long = 0,
    val deliveryFeePaise: Long = 0,
    val itemCount: Int,
    val wholesaler: WholesalerRef? = null,
    val retailer: RetailerRef? = null,
    val address: OrderAddress,
    val items: List<OrderItem>,
    val timeline: List<TimelineEvent>,
    val pickup: Pickup? = null,
    val distanceKm: Double? = null,
    /** Wholesaler only: Rabzo's share of this order. */
    val commissionPaise: Long? = null,
    /** What the rider collects at the door for the shop, if anything. */
    val collectPaise: Long? = null,
    val collectedAt: String? = null,
    /** When the wholesaler confirmed having the amount. */
    val settledAt: String? = null,
    val cancelledBy: String? = null,
    val cancelReason: String? = null,
    val deliveredAt: String? = null,
    val deliveryPartner: PersonRef? = null,
    val deliveryAccepted: Boolean = false,
    /** The rider said they are almost there. */
    val arriving: Boolean = false,
    /** 4-digit code the retailer gives the rider; shown once the goods are on the way. */
    val deliveryOtp: String? = null,
    val createdAt: String,
    /** Rough arrival time while the order is on its way; null once delivered or cancelled. */
    val estimatedDeliveryAt: String? = null,
    /** Set when this is the free order that replaces parts of an earlier one. */
    val replacementFor: OrderRef? = null,
    /** The latest replacement request on this order, if any. */
    val replacement: Replacement? = null,
    /** Until when the retailer can still ask for a replacement; null when they cannot. */
    val replaceableUntil: String? = null,
)

@Serializable data class OrderRef(val id: String, val orderNumber: String)

@Serializable
data class Replacement(
    val id: String,
    val orderId: String,
    val orderNumber: String,
    /** requested, approved, rejected, completed or cancelled. */
    val status: String,
    val reason: String,
    val photoUrls: List<String> = emptyList(),
    val items: List<ReplacementItem>,
    val decisionNote: String? = null,
    val decidedAt: String? = null,
    val replacementOrder: ReplacementOrder? = null,
    val retailer: ReplacementShop,
    val wholesaler: ReplacementWholesaler,
    val createdAt: String,
)
@Serializable data class ReplacementItem(val orderItemId: String, val productName: String, val variantName: String = "", val qty: Int)
@Serializable data class ReplacementOrder(val id: String, val orderNumber: String, val status: String)
@Serializable data class ReplacementShop(val id: String, val shopName: String)
@Serializable data class ReplacementWholesaler(val id: String, val businessName: String)
@Serializable data class ReplacementPick(val orderItemId: String, val qty: Int)
@Serializable data class ReplacementBody(val items: List<ReplacementPick>, val reason: String, val photoKeys: List<String> = emptyList())

@Serializable data class ReasonBody(val reason: String? = null)
@Serializable data class ReviewBody(val rating: Int, val comment: String? = null)
@Serializable data class ReportBody(val reason: String)

@Serializable
data class MyReview(val rating: Int, val comment: String? = null)

@Serializable
data class PublicReview(val id: String, val rating: Int, val comment: String? = null, val reviewerName: String, val createdAt: String)

interface ShopApi {
    @GET("v1/categories") suspend fun categories(): Items<Category>
    @GET("v1/brands") suspend fun brands(): Items<Brand>
    @GET("v1/banners") suspend fun banners(): Items<Banner>

    /** Wholesalers' shops, nearest first. [q] matches the shop, its city or anything it sells. */
    @GET("v1/shops") suspend fun shops(@Query("q") q: String? = null): Items<Shop>
    @GET("v1/shops/{id}") suspend fun shop(@Path("id") id: String): Shop

    @GET("v1/products")
    suspend fun products(
        @Query("q") q: String? = null,
        @Query("categoryId") categoryId: String? = null,
        @Query("brandId") brandId: String? = null,
        @Query("shopId") shopId: String? = null,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int = 20,
    ): Page<ProductSummary>

    @GET("v1/products/{id}") suspend fun product(@Path("id") id: String): ProductDetail

    @GET("v1/cart") suspend fun cart(@Query("couponCode") couponCode: String? = null, @Query("shopId") shopId: String? = null): Cart
    @PUT("v1/cart/items/{variantId}") suspend fun setQty(@Path("variantId") variantId: String, @Body body: QtyBody): Cart
    @DELETE("v1/cart/items/{variantId}") suspend fun removeLine(@Path("variantId") variantId: String): Cart

    @GET("v1/wishlist") suspend fun wishlist(): Items<ProductSummary>
    @PUT("v1/wishlist/{productId}") suspend fun addToWishlist(@Path("productId") productId: String)
    @DELETE("v1/wishlist/{productId}") suspend fun removeFromWishlist(@Path("productId") productId: String)

    @GET("v1/me/addresses") suspend fun addresses(): Items<Address>
    @POST("v1/me/addresses") suspend fun addAddress(@Body body: AddressInput): Address
    @PATCH("v1/me/addresses/{id}") suspend fun updateAddress(@Path("id") id: String, @Body body: AddressInput): Address
    @DELETE("v1/me/addresses/{id}") suspend fun deleteAddress(@Path("id") id: String)

    @GET("v1/pay-later") suspend fun payLater(): PayLaterOverview
    @GET("v1/pay-later/quote") suspend fun payLaterQuote(@Query("shopId") shopId: String, @Query("couponCode") couponCode: String? = null): PayLaterQuote

    @POST("v1/orders") suspend fun placeOrder(@Body body: PlaceOrderBody): PlacedOrders
    @GET("v1/orders") suspend fun orders(@Query("q") q: String? = null, @Query("scope") scope: String? = null, @Query("cursor") cursor: String? = null, @Query("limit") limit: Int = 50): Page<OrderSummary>
    @GET("v1/orders/{id}") suspend fun order(@Path("id") id: String): OrderDetail
    @POST("v1/orders/{id}/cancel") suspend fun cancelOrder(@Path("id") id: String, @Body body: ReasonBody): OrderDetail
    @POST("v1/orders/{id}/replacement/photo-url") suspend fun replacementPhotoUrl(@Path("id") id: String, @Body body: `in`.partpoint.app.sell.UploadRequest): `in`.partpoint.app.sell.UploadTicket
    @POST("v1/orders/{id}/replacement") suspend fun requestReplacement(@Path("id") id: String, @Body body: ReplacementBody): Replacement
    @POST("v1/retailer/replacements/{id}/withdraw") suspend fun withdrawReplacement(@Path("id") id: String): Replacement


    @GET("v1/products/{id}/reviews") suspend fun productReviews(@Path("id") id: String, @Query("cursor") cursor: String? = null): Page<PublicReview>

    @PUT("v1/orders/{orderId}/reviews/{productId}")
    suspend fun review(@Path("orderId") orderId: String, @Path("productId") productId: String, @Body body: ReviewBody): MyReview

    @POST("v1/reviews/{id}/report") suspend fun reportReview(@Path("id") id: String, @Body body: ReportBody)
}
