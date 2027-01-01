package com.siarr.app

import android.content.ContentProvider
import android.content.ContentValues
import android.database.MatrixCursor
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelFileDescriptor
import android.os.ProxyFileDescriptorCallback
import android.os.storage.StorageManager
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.OsConstants
import androidx.annotation.RequiresApi
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.FileNotFoundException
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

// Android's media extractor issues small overlapping reads, including reads
// just behind its last offset. Reuse a bounded window and the live connection.
internal class VideoWindow(private val open: (Long) -> java.io.InputStream) {
    private val buffer = ByteArray(256 * 1024)
    private var start = 0L
    private var end = 0L
    private var input: java.io.InputStream? = null

    fun read(offset: Long, length: Int, data: ByteArray) {
        if (offset < start || offset - end > buffer.size || input == null) {
            input = open(offset)
            start = offset
            end = offset
        }
        var copied = 0
        while (copied < length) {
            val pos = offset + copied
            if (pos >= end) {
                val write = (end % buffer.size).toInt()
                val needed = minOf(buffer.size - write, (pos - end).toInt() + length - copied)
                val n = input!!.read(buffer, write, needed)
                if (n <= 0) throw IOException()
                end += n
                start = maxOf(start, end - buffer.size)
            } else {
                val read = (pos % buffer.size).toInt()
                val n = minOf(length - copied, (end - pos).toInt(), buffer.size - read)
                buffer.copyInto(data, copied, read, read + n)
                copied += n
            }
        }
    }
}

// Only the random content URI crosses the process boundary. Never grant a
// directory, expose the upstream URL, or forward authorization on redirects.
internal class VideoGrant(authority: String, url: String, auth: String, container: String) {
    val uri: Uri = Uri.Builder().scheme("content").authority(authority)
        .appendPath(UUID.randomUUID().toString()).appendPath("video.$container").build()
    val mime = when (container.lowercase()) {
        "mkv" -> "video/x-matroska"
        "webm" -> "video/webm"
        "ts", "mpegts", "m2ts" -> "video/mp2t"
        "mov" -> "video/quicktime"
        "avi", "xvid" -> "video/x-msvideo"
        "mpeg", "mpg", "vob" -> "video/mpeg"
        "asf", "wmv" -> "video/x-ms-asf"
        "ogm", "ogv" -> "video/ogg"
        else -> "video/mp4"
    }
    private val request = Request.Builder().url(url).header("Authorization", auth)
        .header("Accept-Encoding", "identity").build()
    private val calls = ConcurrentHashMap.newKeySet<Call>()
    @Volatile private var revoked = false
    var size = 0L
        private set

    private fun fetch(range: String): Call {
        val call = client.newCall(request.newBuilder().header("Range", "bytes=$range").build())
        calls.add(call)
        if (revoked) call.cancel()
        return call
    }

    fun prepare() {
        val call = fetch("0-0")
        try {
            call.execute().use { response ->
                val range = response.header("Content-Range").orEmpty()
                size = range.substringAfter('/').toLongOrNull() ?: 0L
                if (size <= 0 || response.code != 206 || range != "bytes 0-0/$size") throw IOException()
            }
        } finally {
            calls.remove(call)
        }
    }

    @Synchronized fun publish() {
        check(!revoked && active == null)
        active = this
    }

    @Synchronized fun revoke() {
        revoked = true
        if (active === this) active = null
        calls.forEach { it.cancel() }
    }

    @RequiresApi(26)
    fun open(storage: StorageManager): ParcelFileDescriptor {
        if (revoked) throw FileNotFoundException()
        // Keep a single sequential HTTP response per descriptor. A real seek
        // starts a new range, independent of any metadata reader's offset.
        val callback = object : ProxyFileDescriptorCallback() {
            private var call: Call? = null
            private var response: Response? = null
            private val window = VideoWindow { offset ->
                closeRange()
                val pending = fetch("$offset-")
                call = pending
                val result = pending.execute()
                response = result
                if (result.code != 206 || result.header("Content-Range") != "bytes $offset-${size - 1}/$size") {
                    throw IOException()
                }
                result.body?.byteStream() ?: throw IOException()
            }

            override fun onGetSize() = size

            override fun onRead(offset: Long, count: Int, data: ByteArray): Int {
                if (revoked || offset < 0) throw ErrnoException("read", OsConstants.EIO)
                if (offset >= size || count == 0) return 0
                try {
                    val length = minOf(count.toLong(), size - offset).toInt()
                    window.read(offset, length, data)
                    if (revoked) throw IOException()
                    return length
                } catch (_: IOException) {
                    closeRange()
                    throw ErrnoException("read", OsConstants.EIO)
                }
            }

            override fun onRelease() = closeRange()

            private fun closeRange() {
                call?.let { it.cancel(); calls.remove(it) }
                response?.close()
                call = null
                response = null
            }
        }
        return storage.openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY, callback, Handler(worker.looper))
    }

    companion object {
        private val worker by lazy { HandlerThread("SiarrVideo").apply { start() } }
        private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
        @Volatile private var active: VideoGrant? = null
        fun lookup(uri: Uri) = active?.takeIf { !it.revoked && it.uri == uri }
    }
}

class SiarrVideoProvider : ContentProvider() {
    override fun onCreate() = true
    override fun getType(uri: Uri) = VideoGrant.lookup(uri)?.mime

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r" || Build.VERSION.SDK_INT < 26) throw FileNotFoundException()
        val grant = VideoGrant.lookup(uri) ?: throw FileNotFoundException()
        val storage = context?.getSystemService(StorageManager::class.java) ?: throw FileNotFoundException()
        return grant.open(storage)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?): MatrixCursor? {
        val grant = VideoGrant.lookup(uri) ?: return null
        val names = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(names).apply {
            addRow(names.map { when (it) {
                OpenableColumns.DISPLAY_NAME -> uri.lastPathSegment
                OpenableColumns.SIZE -> grant.size
                else -> null
            } })
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
