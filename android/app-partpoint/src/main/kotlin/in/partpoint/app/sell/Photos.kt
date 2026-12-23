package `in`.partpoint.app.sell

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import dagger.hilt.android.qualifiers.ApplicationContext
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.BareClient
import `in`.partpoint.core.network.apiCall
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.io.IOException
import javax.inject.Inject

private const val LONGEST_SIDE = 1280
private const val MAX_BYTES = 1024 * 1024

/** Shrinks a photo on the phone to WebP under 1 MB (what the server takes) and adds it to a product. */
class PhotoUploader @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: SellerApi,
    /** Without our sign-in token: the upload goes to the photo storage, not to our server. */
    @BareClient private val client: OkHttpClient,
) {
    suspend fun add(productId: String, photo: Uri) = apiCall {
        val key = put(photo) { size -> api.imageUpload(productId, UploadRequest(size)) }
        api.attachImage(productId, AttachImage(key))
    }

    /** Shrinks and uploads one photo with a ticket from [ticket]; returns the stored photo's key. */
    suspend fun upload(photo: Uri, ticket: suspend (sizeBytes: Int) -> UploadTicket): String = apiCall { put(photo, ticket) }

    private suspend fun put(photo: Uri, ticket: suspend (Int) -> UploadTicket): String {
        val bytes = withContext(Dispatchers.IO) { webp(photo) } ?: throw ApiException.Http(400, "BAD_PHOTO", "This photo could not be opened. Choose another one.")
        val t = ticket(bytes.size)
        withContext(Dispatchers.IO) {
            val request = Request.Builder().url(t.upload.url).put(bytes.toRequestBody("image/webp".toMediaType()))
            t.upload.headers.forEach { (k, v) -> request.header(k, v) }
            client.newCall(request.build()).execute().use { if (!it.isSuccessful) throw ApiException.Http(it.code, "UPLOAD_FAILED", "The photo could not be uploaded. Try again.") }
        }
        return t.objectKey
    }

    private fun webp(uri: Uri): ByteArray? {
        val bitmap = decode(uri) ?: return null
        @Suppress("DEPRECATION")
        val format = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP
        return listOf(82, 65, 45).firstNotNullOfOrNull { quality ->
            ByteArrayOutputStream().also { bitmap.compress(format, quality, it) }.toByteArray().takeIf { it.size in 1..MAX_BYTES }
        }
    }

    private fun decode(uri: Uri): Bitmap? = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // Also turns photos the right way up.
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
                val scale = LONGEST_SIDE.toFloat() / maxOf(info.size.width, info.size.height)
                if (scale < 1) decoder.setTargetSize((info.size.width * scale).toInt().coerceAtLeast(1), (info.size.height * scale).toInt().coerceAtLeast(1))
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } else {
            val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, size) }
            var sample = 1
            while (maxOf(size.outWidth, size.outHeight) / (sample * 2) >= LONGEST_SIDE) sample *= 2
            context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
        }
    } catch (_: IOException) {
        null
    } catch (_: SecurityException) {
        null
    }
}
