package com.siarr.app

import java.io.InputStream
import java.io.InputStreamReader
import java.io.Reader
import java.io.StringReader
import java.util.Date
import java.util.GregorianCalendar
import java.util.TimeZone
import javax.xml.parsers.SAXParserFactory
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.SAXException
import org.xml.sax.helpers.DefaultHandler

internal object GuideParser {
  private const val BATCH_SIZE = 4000
  private const val HOUR = 3_600_000L

  private fun invalid(): Nothing = throw SAXException("Unsupported XMLTV guide")

  // The caller stages batches and only publishes them after a successful return.
  fun parse(
    input: InputStream,
    ids: Set<String>,
    now: Long,
    batchId: Long,
    checkActive: () -> Unit,
    save: (List<GuideDatabase.Programme>) -> Unit
  ): Int {
    checkActive()
    val source = GuideReader(input, checkActive)
    val times = Times()
    val earliest = now - 6 * HOUR
    val latest = now + 72 * HOUR
    var batch = ArrayList<GuideDatabase.Programme>(BATCH_SIZE)
    var count = 0
    var chars = 0

    fun flush() {
      if (batch.isEmpty()) return
      checkActive()
      save(batch)
      batch = ArrayList(BATCH_SIZE)
    }

    val handler = object : DefaultHandler() {
      private var depth = 0
      private var channel: String? = null
      private var start = 0L
      private var stop = 0L
      private var title = ""
      private var description: String? = null
      private var subtitle: String? = null
      private var field = 0
      private var limit = 0
      private val text = StringBuilder(256)

      override fun resolveEntity(publicId: String?, systemId: String?) = InputSource(StringReader(""))

      override fun skippedEntity(name: String) {
        if (name != "[dtd]") invalid()
      }

      override fun startElement(uri: String?, localName: String?, qName: String, attrs: Attributes) {
        source.unparsed = 0
        if (++depth > 32 || (depth == 1 && qName != "tv")) invalid()
        if (depth == 2 && qName == "programme") {
          val rawId = attrs.getValue("channel")?.trim() ?: return
          if (rawId.length > 512) return
          val id = rawId.lowercase()
          if (id.length > 512 || id !in ids) return
          start = times.parse(attrs.getValue("start")) ?: return
          if (start >= latest) return
          stop = times.parse(attrs.getValue("stop")) ?: return
          if (stop <= earliest || stop <= start) return
          channel = id
          title = ""
          description = null
          subtitle = null
        } else if (depth == 3 && channel != null) {
          when {
            qName == "title" && title.isEmpty() -> { field = 1; limit = 256 }
            qName == "desc" && description == null -> { field = 2; limit = 1200 }
            qName == "sub-title" && subtitle == null -> { field = 3; limit = 256 }
            else -> return
          }
          text.setLength(0)
        }
      }

      override fun characters(ch: CharArray, offset: Int, length: Int) {
        if (limit == 0 || text.length >= limit) return
        // Collapse whitespace across SAX callbacks without allocating a regex per field.
        for (i in offset until offset + length) {
          val c = ch[i]
          if (!c.isWhitespace()) text.append(c)
          else if (text.isNotEmpty() && text.last() != ' ') text.append(' ')
          if (text.length == limit) break
        }
      }

      override fun endElement(uri: String?, localName: String?, qName: String) {
        source.unparsed = 0
        if (depth == 3 && limit != 0) {
          val value = text.toString().trim()
          when (field) {
            1 -> title = value
            2 -> description = value.ifEmpty { null }
            3 -> subtitle = value.ifEmpty { null }
          }
          field = 0
          limit = 0
        } else if (depth == 2) {
          val id = channel
          channel = null
          if (id != null && title.isNotEmpty()) {
            chars += title.length + (description?.length ?: 0) + (subtitle?.length ?: 0)
            if (++count > 500_000 || chars > 128 * 1024 * 1024) invalid()
            batch.add(GuideDatabase.Programme(batchId, id, start, stop, title, description, subtitle))
            if (batch.size == BATCH_SIZE) flush()
          }
        }
        depth--
      }
    }
    val reader = SAXParserFactory.newInstance().newSAXParser().xmlReader
    reader.setFeature("http://xml.org/sax/features/external-general-entities", false)
    reader.setFeature("http://xml.org/sax/features/external-parameter-entities", false)
    reader.entityResolver = handler
    reader.contentHandler = handler
    reader.errorHandler = handler
    reader.parse(InputSource(source))
    checkActive()
    flush()
    return count
  }

  // Inspect the prolog before SAX sees it. Permit an external xmltv.dtd reference, never
  // an internal subset. After the root starts, SAX handles all text, including CDATA.
  private class GuideReader(input: InputStream, val checkActive: () -> Unit) : Reader() {
    private val source = InputStreamReader(input, Charsets.UTF_8.newDecoder())
    private enum class State { PROLOG, TAG, DECLARATION, DOCTYPE, COMMENT, INSTRUCTION, ROOT }
    private var state = State.PROLOG
    private var quote: Char? = null
    private var previous = ' '
    private var beforePrevious = ' '
    private var first = true
    var unparsed = 0

    override fun read(buffer: CharArray, offset: Int, length: Int): Int {
      checkActive()
      var n = source.read(buffer, offset, minOf(length, 65536))
      if (n <= 0) return n
      if (first) {
        first = false
        if (buffer[offset] == '\uFEFF') {
          if (n == 1) return read(buffer, offset, length)
          n--
          System.arraycopy(buffer, offset + 1, buffer, offset, n)
        }
      }
      unparsed += n
      if (unparsed > 1_048_576) invalid()
      if (state == State.ROOT) return n
      for (i in offset until offset + n) {
        val c = buffer[i]
        when (state) {
          State.PROLOG -> if (c == '<') state = State.TAG
          State.TAG -> state = when (c) {
            '?' -> State.INSTRUCTION
            '!' -> State.DECLARATION
            else -> State.ROOT
          }
          State.DECLARATION -> state = if (c == '-') State.COMMENT else State.DOCTYPE
          State.COMMENT -> if (beforePrevious == '-' && previous == '-' && c == '>') state = State.PROLOG
          State.INSTRUCTION -> if (previous == '?' && c == '>') state = State.PROLOG
          State.DOCTYPE -> when {
            c == '[' -> invalid()
            quote != null -> if (c == quote) quote = null
            c == '"' || c == '\'' -> quote = c
            c == '>' -> state = State.PROLOG
          }
          State.ROOT -> break
        }
        beforePrevious = previous
        previous = c
      }
      return n
    }

    override fun close() = Unit // The caller owns the bounded stream.
  }

  // Match xmltv.ts (12 or 14 digits, then optional Z or signed HHMM). Cache repeated
  // UTC midnights and the last numeric zone without allocating a formatter per listing.
  private class Times {
    private val calendar = GregorianCalendar(TimeZone.getTimeZone("UTC")).apply {
      gregorianChange = Date(Long.MIN_VALUE)
      clear()
    }
    private val days = HashMap<Int, Long>(16)
    private var zone = ""
    private var zoneMs = 0L

    private fun digits(s: String, from: Int, size: Int): Int {
      var value = 0
      for (i in from until from + size) {
        val digit = s[i] - '0'
        if (digit !in 0..9) return -1
        value = value * 10 + digit
      }
      return value
    }

    fun parse(s: String?): Long? {
      if (s == null || s.length < 12) return null
      val date = digits(s, 0, 8)
      val hm = digits(s, 8, 4)
      if (date < 0 || hm < 0) return null
      var i = 12
      var second = 0
      if (s.length >= 14 && s[i] in '0'..'9') {
        second = digits(s, i, 2)
        if (second < 0) return null
        i += 2
      }
      var offset = 0L
      if (i < s.length) {
        while (i < s.length && s[i].isWhitespace()) i++
        if (s.length - i == 5 && (s[i] == '+' || s[i] == '-')) {
          if (zone.isEmpty() || !s.endsWith(zone)) {
            val hhmm = digits(s, i + 1, 4)
            if (hhmm < 0) return null
            zone = s.substring(i)
            zoneMs = (hhmm / 100 * 60 + hhmm % 100) * (if (s[i] == '-') -60_000L else 60_000L)
          }
          offset = zoneMs
        } else if (s.length - i != 1 || s[i] != 'Z') return null
      }
      val midnight = days[date] ?: run {
        val year = date / 10_000
        calendar.set(if (year < 100) year + 1900 else year, date / 100 % 100 - 1, date % 100)
        val ms = calendar.timeInMillis
        if (days.size >= 256) days.clear()
        days[date] = ms
        ms
      }
      return midnight + ((hm / 100 * 60 + hm % 100) * 60 + second) * 1000L - offset
    }
  }
}
