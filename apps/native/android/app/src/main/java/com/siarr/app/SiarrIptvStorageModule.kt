package com.siarr.app

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SiarrIptvStorageModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName(): String = "SiarrIptvStorage"

  @ReactMethod
  fun read(scope: String, promise: Promise) {
    execute(promise) {
      val aad = utf8(scope)
      val id = scopeId(aad)
      val file = storageFile(id)
      if (!exists(file)) return@execute null
      val bytes = file.readBytes()
      check(bytes.size >= 1 + IV_BYTES + TAG_BYTES && bytes[0] == VERSION)
      val key = keyStore().getKey(KEY_PREFIX + id, null) as? SecretKey
        ?: error("Storage key is unavailable")
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BYTES * 8, bytes, 1, IV_BYTES))
      cipher.updateAAD(aad)
      val plaintext = cipher.doFinal(bytes, 1 + IV_BYTES, bytes.size - 1 - IV_BYTES)
      try {
        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(plaintext)).toString()
      } finally {
        plaintext.fill(0)
      }
    }
  }

  @ReactMethod
  fun write(scope: String, value: String?, promise: Promise) {
    execute(promise) {
      val aad = utf8(scope)
      val id = scopeId(aad)
      val file = storageFile(id)
      val temporary = File(file.parentFile, "$id.tmp")
      val store = keyStore()
      val alias = KEY_PREFIX + id
      if (value == null) {
        unlink(file)
        unlink(temporary)
        syncDirectory(file.parentFile!!)
        store.deleteEntry(alias)
      } else {
        val existing = store.getKey(alias, null)
        // A lost key must not silently replace an unreadable saved value.
        check(existing != null || !exists(file))
        val key = if (existing != null) {
          existing as SecretKey
        } else {
          KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply {
            init(KeyGenParameterSpec.Builder(
              alias,
              KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            ).setKeySize(256)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .setRandomizedEncryptionRequired(true)
              .build())
          }.generateKey()
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        // Android Keystore generates a fresh random IV; never supply one for encryption.
        cipher.init(Cipher.ENCRYPT_MODE, key)
        check(cipher.iv.size == IV_BYTES)
        cipher.updateAAD(aad)
        val plaintext = utf8(value)
        val encrypted = try {
          cipher.doFinal(plaintext)
        } finally {
          plaintext.fill(0)
        }
        val bytes = byteArrayOf(VERSION) + cipher.iv + encrypted
        try {
          FileOutputStream(temporary).use { output ->
            output.write(bytes)
            output.fd.sync()
          }
          // Same-directory rename commits the complete ciphertext atomically.
          Os.rename(temporary.path, file.path)
          syncDirectory(file.parentFile!!)
        } finally {
          unlink(temporary)
        }
      }
      null
    }
  }

  private fun storageFile(id: String): File {
    val directory = File(reactApplicationContext.noBackupFilesDir, "siarr-iptv-storage")
    check(directory.isDirectory || directory.mkdirs())
    return File(directory, "$id.enc")
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun utf8(value: String): ByteArray {
    val encoded = Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(value))
    return ByteArray(encoded.remaining()).also { encoded.get(it) }
  }

  private fun scopeId(aad: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(aad).joinToString("") {
      "%02x".format(it.toInt() and 0xff)
    }

  private fun exists(file: File): Boolean = try {
    Os.stat(file.path)
    true
  } catch (error: ErrnoException) {
    if (error.errno != OsConstants.ENOENT) throw error
    false
  }

  private fun unlink(file: File) {
    try {
      Os.remove(file.path)
    } catch (error: ErrnoException) {
      if (error.errno != OsConstants.ENOENT) throw error
    }
  }

  private fun syncDirectory(directory: File) {
    val descriptor = Os.open(directory.path, OsConstants.O_RDONLY, 0)
    try {
      Os.fsync(descriptor)
    } finally {
      Os.close(descriptor)
    }
  }

  private fun execute(promise: Promise, action: () -> Any?) {
    try {
      worker.execute {
        try {
          promise.resolve(action())
        } catch (_: Exception) {
          promise.reject("E_IPTV_STORAGE", "Encrypted Live TV storage is unavailable.")
        }
      }
    } catch (_: Exception) {
      promise.reject("E_IPTV_STORAGE", "Encrypted Live TV storage is unavailable.")
    }
  }

  private companion object {
    const val KEYSTORE = "AndroidKeyStore"
    const val KEY_PREFIX = "SiarrIptvStorage."
    const val VERSION: Byte = 1
    const val IV_BYTES = 12
    const val TAG_BYTES = 16
    // Shared across bridge reloads so keys and ciphertext have a single writer.
    val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "SiarrIptvStorage") }
  }
}
