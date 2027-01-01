#import <CommonCrypto/CommonCrypto.h>
#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTInvalidating.h>
#import <Security/Security.h>
#import <libxml/SAX2.h>
#import <libxml/parser.h>
#import <sqlite3.h>
#import <string.h>
#import <time.h>
#import <zlib.h>

static const int64_t kMaxDecompressedBytes = 128LL * 1024 * 1024;
static const int64_t kMaxStoredChars = 128LL * 1024 * 1024;
static const int kMaxProgrammes = 500000;
static const int kMaxUnparsedBytes = 1048576;
static const int kBatchSize = 4000;
static const int kCatalogueChunkSize = 128 * 1024;
static const int64_t kHourMs = 3600000LL;
static NSString *const kGuideKeyAccount = @"SiarrGuideCatalogue.v1";

static double monotonicMs(void) {
  return (double)clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000000.0;
}

@interface SiarrGuideRow : NSObject {
@public
  NSString *_channel;
  int64_t _start;
  int64_t _stop;
  NSString *_title;
  NSString *_desc;
  NSString *_subtitle;
}
@end

@implementation SiarrGuideRow
@end

@interface SiarrGuideJob : NSObject
@property(nonatomic, copy) NSString *jobId;
@property(nonatomic, copy) NSString *profile;
@property(atomic, strong) NSURLSessionDataTask *task;
@end

@implementation SiarrGuideJob
@end

// Pure integer proleptic Gregorian civil-to-days (matches Java GregorianCalendar / JS Date.UTC).
static int64_t daysFromCivil(int y, int m, int d) {
  y -= (m <= 2);
  const int era = (y >= 0 ? y : y - 399) / 400;
  const unsigned yoe = (unsigned)(y - era * 400);
  const unsigned doy = (153U * (unsigned)(m + (m > 2 ? -3 : 9)) + 2U) / 5U + (unsigned)d - 1U;
  const unsigned doe = yoe * 365U + yoe / 4U - yoe / 100U + doy;
  return (int64_t)era * 146097LL + (int64_t)doe - 719468LL;
}

static int parseDigits(const char *s, size_t from, size_t count) {
  int value = 0;
  for (size_t i = from; i < from + count; i++) {
    int d = s[i] - '0';
    if (d < 0 || d > 9) return -1;
    value = value * 10 + d;
  }
  return value;
}

static BOOL parseXmltvTime(const char *s, size_t len, int64_t *outMs) {
  if (!s || len < 12) return NO;
  int year = parseDigits(s, 0, 4);
  int month = parseDigits(s, 4, 2);
  int day = parseDigits(s, 6, 2);
  int hour = parseDigits(s, 8, 2);
  int minute = parseDigits(s, 10, 2);
  if (year < 0 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || minute < 0) return NO;
  size_t i = 12;
  int second = 0;
  if (len >= 14 && s[i] >= '0' && s[i] <= '9') {
    second = parseDigits(s, i, 2);
    if (second < 0) return NO;
    i += 2;
  }
  int64_t offsetMs = 0;
  if (i < len) {
    while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++;
    if (len - i == 5 && (s[i] == '+' || s[i] == '-')) {
      int hh = parseDigits(s, i + 1, 2);
      int mm = parseDigits(s, i + 3, 2);
      if (hh < 0 || mm < 0) return NO;
      offsetMs = ((int64_t)hh * 60LL + (int64_t)mm) * (s[i] == '-' ? -60000LL : 60000LL);
    } else if (len - i != 1 || s[i] != 'Z') {
      return NO;
    }
  }
  if (year < 100) year += 1900;
  int64_t midnightMs = daysFromCivil(year, month, day) * 86400000LL;
  *outMs = midnightMs + (((int64_t)hour * 60LL + (int64_t)minute) * 60LL + (int64_t)second) * 1000LL - offsetMs;
  return YES;
}

static NSString *unescapeXmlAttr(const char *bytes, size_t len) {
  if (!bytes || len == 0) return @"";
  if (!memchr(bytes, '&', len)) {
    return [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
  }
  NSMutableString *out = [NSMutableString stringWithCapacity:len];
  size_t i = 0;
  while (i < len) {
    if (bytes[i] == '&') {
      const char *semi = memchr(bytes + i + 1, ';', len - i - 1);
      if (semi) {
        size_t elen = (size_t)(semi - (bytes + i + 1));
        const char *e = bytes + i + 1;
        if (elen == 3 && memcmp(e, "amp", 3) == 0) { [out appendString:@"&"]; i += 5; continue; }
        if (elen == 2 && memcmp(e, "lt", 2) == 0) { [out appendString:@"<"]; i += 4; continue; }
        if (elen == 2 && memcmp(e, "gt", 2) == 0) { [out appendString:@">"]; i += 4; continue; }
        if (elen == 4 && memcmp(e, "quot", 4) == 0) { [out appendString:@"\""]; i += 6; continue; }
        if (elen == 4 && memcmp(e, "apos", 4) == 0) { [out appendString:@"'"]; i += 6; continue; }
        if (elen >= 2 && e[0] == '#') {
          char buf[16];
          if (elen < sizeof(buf)) {
            memcpy(buf, e + 1, elen - 1);
            buf[elen - 1] = '\0';
            char *endp = NULL;
            unsigned long cp = (buf[0] == 'x' || buf[0] == 'X')
              ? strtoul(buf + 1, &endp, 16) : strtoul(buf, &endp, 10);
            if (endp && *endp == '\0' && cp > 0 && cp <= 0x10FFFF) {
              uint32_t u32 = (uint32_t)cp;
              NSString *ch = [[NSString alloc] initWithBytes:&u32 length:sizeof(u32) encoding:NSUTF32LittleEndianStringEncoding];
              if (ch) { [out appendString:ch]; i = (size_t)(semi - bytes) + 1; continue; }
            }
          }
        }
      }
    }
    size_t start = i;
    i++;
    while (i < len && bytes[i] != '&') i++;
    NSString *seg = [[NSString alloc] initWithBytes:bytes + start length:i - start encoding:NSUTF8StringEncoding];
    if (seg) [out appendString:seg];
  }
  return out;
}

typedef enum {
  PrologStart = 0,
  PrologTag,
  PrologDecl,
  PrologDoctype,
  PrologComment,
  PrologPI,
  PrologRoot
} PrologState;

@interface SiarrXmltvStreamHandler : NSObject <NSURLSessionDataDelegate> {
@public
  xmlParserCtxtPtr _ctxt;
  NSSet<NSString *> *_channelIds;
  NSMutableArray<SiarrGuideRow *> *_batch;
  NSMutableString *_textBuf;
  NSString *_channel;
  NSString *_title;
  NSString *_desc;
  NSString *_subtitle;
  int64_t _earliestMs;
  int64_t _latestMs;
  int64_t _startMs;
  int64_t _stopMs;
  int64_t _storedChars;
  int _depth;
  int _field; // 0=none, 1=title, 2=desc, 3=sub-title
  NSUInteger _fieldLimit;
  int _count;
  int _unparsedBytes;
  BOOL _sawRoot;
  BOOL _parseFailed;
  PrologState _prolog;
  char _prologQuote;
  char _prevChar;
  char _prevPrevChar;
  int _bomSeen;
  BOOL (^_isActive)(void);
  BOOL (^_flushBatch)(NSArray<SiarrGuideRow *> *rows);

  dispatch_semaphore_t _done;
  double _requestStartMs;
  double _connectMs;
  double _readMs;
  BOOL _gotResponse;
  BOOL _streamFailed;
  int64_t _decompressedBytes;
  uint8_t _magic[2];
  int _magicLen;
  BOOL _gzipChecked;
  BOOL _isGzip;
  BOOL _gzipInit;
  BOOL _gzipEnded;
  z_stream _zs;
}
@end

static void failHandler(SiarrXmltvStreamHandler *h) {
  h->_parseFailed = YES;
  if (h->_ctxt) xmlStopParser(h->_ctxt);
}

static xmlParserInputPtr onResolveEntity(void *ctx, const xmlChar *publicId, const xmlChar *systemId) {
  return NULL;
}

static void onXmlError(void *ctx, const char *msg, ...) {
  SiarrXmltvStreamHandler *h = (__bridge SiarrXmltvStreamHandler *)ctx;
  if (h) failHandler(h);
}

static void onStartElementNs(void *ctx,
                             const xmlChar *localname,
                             const xmlChar *prefix,
                             const xmlChar *URI,
                             int nb_namespaces,
                             const xmlChar **namespaces,
                             int nb_attributes,
                             int nb_defaulted,
                             const xmlChar **attributes) {
  SiarrXmltvStreamHandler *h = (__bridge SiarrXmltvStreamHandler *)ctx;
  if (!h || h->_parseFailed) return;
  if (!h->_isActive()) { failHandler(h); return; }
  h->_unparsedBytes = 0;
  h->_depth++;
  if (h->_depth > 32) { failHandler(h); return; }

  const char *name = (const char *)localname;
  if (h->_depth == 1) {
    if (prefix != NULL || strcmp(name, "tv") != 0) {
      failHandler(h);
      return;
    }
    h->_sawRoot = YES;
    return;
  }

  if (h->_depth == 2 && prefix == NULL && strcmp(name, "programme") == 0) {
    const char *chanPtr = NULL; size_t chanLen = 0;
    const char *startPtr = NULL; size_t startLen = 0;
    const char *stopPtr = NULL; size_t stopLen = 0;
    for (int i = 0; i < nb_attributes; i++) {
      const char *aName = (const char *)attributes[5 * i];
      const char *aPrefix = (const char *)attributes[5 * i + 1];
      if (aPrefix != NULL) continue;
      const char *valStart = (const char *)attributes[5 * i + 3];
      const char *valEnd = (const char *)attributes[5 * i + 4];
      size_t vLen = (valStart && valEnd && valEnd >= valStart) ? (size_t)(valEnd - valStart) : 0;
      if (strcmp(aName, "channel") == 0) { chanPtr = valStart; chanLen = vLen; }
      else if (strcmp(aName, "start") == 0) { startPtr = valStart; startLen = vLen; }
      else if (strcmp(aName, "stop") == 0) { stopPtr = valStart; stopLen = vLen; }
    }
    if (!chanPtr || chanLen == 0 || chanLen > 1024) return;
    @autoreleasepool {
      NSString *rawId = unescapeXmlAttr(chanPtr, chanLen);
      NSString *trimmed = [rawId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
      if (trimmed.length == 0 || trimmed.length > 512) return;
      NSString *lower = trimmed.lowercaseString;
      if (lower.length > 512) return;
      NSString *canonical = [h->_channelIds member:lower];
      if (!canonical) return;
      int64_t startMs = 0, stopMs = 0;
      if (!parseXmltvTime(startPtr, startLen, &startMs) || startMs >= h->_latestMs) return;
      if (!parseXmltvTime(stopPtr, stopLen, &stopMs) || stopMs <= h->_earliestMs || stopMs <= startMs) return;
      h->_channel = canonical;
      h->_startMs = startMs;
      h->_stopMs = stopMs;
      h->_title = nil;
      h->_desc = nil;
      h->_subtitle = nil;
    }
  } else if (h->_depth == 3 && h->_channel != nil && prefix == NULL) {
    if (strcmp(name, "title") == 0 && h->_title == nil) {
      h->_field = 1; h->_fieldLimit = 256;
    } else if (strcmp(name, "desc") == 0 && h->_desc == nil) {
      h->_field = 2; h->_fieldLimit = 1200;
    } else if (strcmp(name, "sub-title") == 0 && h->_subtitle == nil) {
      h->_field = 3; h->_fieldLimit = 256;
    } else {
      return;
    }
    [h->_textBuf setString:@""];
  }
}

static void onCharacters(void *ctx, const xmlChar *ch, int len) {
  SiarrXmltvStreamHandler *h = (__bridge SiarrXmltvStreamHandler *)ctx;
  if (!h || h->_parseFailed || h->_field == 0 || len <= 0) return;
  if (h->_textBuf.length >= h->_fieldLimit) return;
  @autoreleasepool {
    NSString *piece = [[NSString alloc] initWithBytes:ch length:(NSUInteger)len encoding:NSUTF8StringEncoding];
    if (!piece.length) return;
    NSCharacterSet *ws = [NSCharacterSet whitespaceAndNewlineCharacterSet];
    NSUInteger pLen = piece.length;
    NSUInteger curLen = h->_textBuf.length;
    BOOL lastSpace = curLen > 0 && [h->_textBuf characterAtIndex:curLen - 1] == ' ';
    NSUInteger runStart = NSNotFound;
    for (NSUInteger i = 0; i < pLen && curLen < h->_fieldLimit; i++) {
      unichar c = [piece characterAtIndex:i];
      if ([ws characterIsMember:c]) {
        if (runStart != NSNotFound) {
          NSUInteger take = MIN(i - runStart, h->_fieldLimit - curLen);
          [h->_textBuf appendString:[piece substringWithRange:NSMakeRange(runStart, take)]];
          curLen += take;
          runStart = NSNotFound;
        }
        if (curLen > 0 && !lastSpace && curLen < h->_fieldLimit) {
          [h->_textBuf appendString:@" "];
          curLen++;
          lastSpace = YES;
        }
      } else {
        if (runStart == NSNotFound) runStart = i;
        lastSpace = NO;
        // Avoid splitting a UTF-16 surrogate pair at the exact character limit.
        if (curLen + (i - runStart + 1) >= h->_fieldLimit) {
          NSUInteger end = i + 1;
          if (CFStringIsSurrogateHighCharacter(c) && end < pLen) end--;
          if (end > runStart) {
            [h->_textBuf appendString:[piece substringWithRange:NSMakeRange(runStart, end - runStart)]];
            curLen += (end - runStart);
          }
          runStart = NSNotFound;
          break;
        }
      }
    }
    if (runStart != NSNotFound && curLen < h->_fieldLimit) {
      NSUInteger take = MIN(pLen - runStart, h->_fieldLimit - curLen);
      if (take > 0 && CFStringIsSurrogateHighCharacter([piece characterAtIndex:runStart + take - 1]) &&
          runStart + take < pLen) {
        take--;
      }
      if (take > 0) {
        [h->_textBuf appendString:[piece substringWithRange:NSMakeRange(runStart, take)]];
      }
    }
  }
}

static void onEndElementNs(void *ctx, const xmlChar *localname, const xmlChar *prefix, const xmlChar *URI) {
  SiarrXmltvStreamHandler *h = (__bridge SiarrXmltvStreamHandler *)ctx;
  if (!h || h->_parseFailed) return;
  h->_unparsedBytes = 0;
  if (h->_depth == 3 && h->_field != 0) {
    NSString *val = nil;
    @autoreleasepool {
      val = [[h->_textBuf stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] copy];
    }
    if (h->_field == 1) {
      if (val.length > 0) h->_title = val;
    } else if (h->_field == 2) {
      h->_desc = val.length > 0 ? val : nil;
    } else if (h->_field == 3) {
      h->_subtitle = val.length > 0 ? val : nil;
    }
    h->_field = 0;
    h->_fieldLimit = 0;
  } else if (h->_depth == 2) {
    NSString *chan = h->_channel;
    NSString *title = h->_title;
    NSString *desc = h->_desc;
    NSString *subtitle = h->_subtitle;
    h->_channel = nil;
    h->_title = nil;
    h->_desc = nil;
    h->_subtitle = nil;
    if (chan != nil && title.length > 0) {
      h->_storedChars += (int64_t)title.length + (int64_t)desc.length + (int64_t)subtitle.length;
      if (++h->_count > kMaxProgrammes || h->_storedChars > kMaxStoredChars) {
        failHandler(h);
        return;
      }
      SiarrGuideRow *row = [[SiarrGuideRow alloc] init];
      row->_channel = chan;
      row->_start = h->_startMs;
      row->_stop = h->_stopMs;
      row->_title = title;
      row->_desc = desc;
      row->_subtitle = subtitle;
      [h->_batch addObject:row];
      if (h->_batch.count >= kBatchSize) {
        if (!h->_isActive() || !h->_flushBatch(h->_batch)) {
          failHandler(h);
          return;
        }
        [h->_batch removeAllObjects];
      }
    }
  }
  h->_depth--;
}

@implementation SiarrXmltvStreamHandler

- (void)dealloc {
  if (_gzipInit) {
    inflateEnd(&_zs);
    _gzipInit = NO;
  }
}

- (BOOL)scanPrologAndFeed:(const uint8_t *)bytes length:(size_t)len {
  if (_parseFailed || !_isActive()) { failHandler(self); return NO; }
  if (len == 0) return YES;

  // Strip optional UTF-8 BOM (EF BB BF) across chunk boundaries.
  while (len > 0 && _bomSeen < 3) {
    static const uint8_t kBom[3] = {0xEF, 0xBB, 0xBF};
    if (bytes[0] == kBom[_bomSeen]) {
      _bomSeen++;
      bytes++;
      len--;
    } else {
      if (_bomSeen > 0) {
        uint8_t prefix[2];
        int pLen = _bomSeen;
        for (int i = 0; i < pLen; i++) prefix[i] = kBom[i];
        _bomSeen = 3;
        if (![self scanPrologAndFeed:prefix length:(size_t)pLen]) return NO;
      } else {
        _bomSeen = 3;
      }
      break;
    }
  }
  if (len == 0) return YES;

  if (_prolog != PrologRoot) {
    for (size_t i = 0; i < len; i++) {
      char c = (char)bytes[i];
      switch (_prolog) {
        case PrologStart:
          if (c == '<') _prolog = PrologTag;
          break;
        case PrologTag:
          if (c == '?') _prolog = PrologPI;
          else if (c == '!') _prolog = PrologDecl;
          else _prolog = PrologRoot;
          break;
        case PrologDecl:
          _prolog = (c == '-') ? PrologComment : PrologDoctype;
          break;
        case PrologComment:
          if (_prevPrevChar == '-' && _prevChar == '-' && c == '>') _prolog = PrologStart;
          break;
        case PrologPI:
          if (_prevChar == '?' && c == '>') _prolog = PrologStart;
          break;
        case PrologDoctype:
          if (c == '[') { failHandler(self); return NO; }
          if (_prologQuote != 0) {
            if (c == _prologQuote) _prologQuote = 0;
          } else if (c == '"' || c == '\'') {
            _prologQuote = c;
          } else if (c == '>') {
            _prolog = PrologStart;
          }
          break;
        case PrologRoot:
          break;
      }
      _prevPrevChar = _prevChar;
      _prevChar = c;
      if (_prolog == PrologRoot) break;
    }
  }

  size_t offset = 0;
  while (offset < len) {
    if (_parseFailed || !_isActive()) { failHandler(self); return NO; }
    size_t piece = MIN((size_t)65536, len - offset);
    _unparsedBytes += (int)piece;
    if (_unparsedBytes > kMaxUnparsedBytes) { failHandler(self); return NO; }
    int rc = xmlParseChunk(_ctxt, (const char *)(bytes + offset), (int)piece, 0);
    if (rc != 0 || _parseFailed) { failHandler(self); return NO; }
    offset += piece;
  }
  return YES;
}

- (BOOL)feedDecompressed:(const uint8_t *)bytes length:(size_t)len {
  if (len == 0) return YES;
  _decompressedBytes += (int64_t)len;
  if (_decompressedBytes > kMaxDecompressedBytes) {
    _streamFailed = YES;
    failHandler(self);
    return NO;
  }
  if (![self scanPrologAndFeed:bytes length:len]) {
    _streamFailed = YES;
    return NO;
  }
  return YES;
}

- (BOOL)feedGzip:(const uint8_t *)bytes length:(size_t)len {
  if (!_gzipInit) {
    memset(&_zs, 0, sizeof(_zs));
    if (inflateInit2(&_zs, 16 + MAX_WBITS) != Z_OK) {
      _streamFailed = YES;
      return NO;
    }
    _gzipInit = YES;
  }
  uint8_t outBuf[65536];
  _zs.next_in = (Bytef *)bytes;
  _zs.avail_in = (uInt)len;
  while (_zs.avail_in > 0) {
    _gzipEnded = NO;
    _zs.next_out = outBuf;
    _zs.avail_out = sizeof(outBuf);
    int ret = inflate(&_zs, Z_NO_FLUSH);
    size_t produced = sizeof(outBuf) - _zs.avail_out;
    if (produced > 0 && ![self feedDecompressed:outBuf length:produced]) return NO;
    if (ret == Z_STREAM_END) {
      _gzipEnded = YES;
      if (_zs.avail_in > 0) {
        if (inflateReset(&_zs) != Z_OK) { _streamFailed = YES; return NO; }
      }
    } else if (ret != Z_OK && ret != Z_BUF_ERROR) {
      _streamFailed = YES;
      return NO;
    } else if (ret == Z_BUF_ERROR && produced == 0) {
      break;
    }
  }
  return YES;
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)dataTask
didReceiveResponse:(NSURLResponse *)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
  if (!_gotResponse) {
    _gotResponse = YES;
    _connectMs = monotonicMs() - _requestStartMs;
  }
  if ([response isKindOfClass:[NSHTTPURLResponse class]]) {
    NSInteger code = ((NSHTTPURLResponse *)response).statusCode;
    if (code < 200 || code >= 300) {
      _streamFailed = YES;
      completionHandler(NSURLSessionResponseCancel);
      return;
    }
  }
  if (!_isActive()) {
    _streamFailed = YES;
    completionHandler(NSURLSessionResponseCancel);
    return;
  }
  completionHandler(NSURLSessionResponseAllow);
}

- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)dataTask
    didReceiveData:(NSData *)data {
  if (_streamFailed || _parseFailed || !_isActive()) {
    [dataTask cancel];
    return;
  }
  double t0 = monotonicMs();
  const uint8_t *bytes = (const uint8_t *)data.bytes;
  size_t len = data.length;
  if (!_gzipChecked) {
    while (_magicLen < 2 && len > 0) {
      _magic[_magicLen++] = *bytes++;
      len--;
    }
    if (_magicLen < 2) return;
    _gzipChecked = YES;
    _isGzip = (_magic[0] == 0x1F && _magic[1] == 0x8B);
    BOOL ok = _isGzip ? [self feedGzip:_magic length:2] : [self feedDecompressed:_magic length:2];
    if (!ok) { [dataTask cancel]; return; }
  }
  if (len > 0) {
    BOOL ok = _isGzip ? [self feedGzip:bytes length:len] : [self feedDecompressed:bytes length:len];
    if (!ok) { [dataTask cancel]; return; }
  }
  _readMs += (monotonicMs() - t0);
}

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
didCompleteWithError:(NSError *)error {
  if (error) {
    _streamFailed = YES;
  } else if (!_streamFailed) {
    if (!_gzipChecked && _magicLen > 0) {
      [self feedDecompressed:_magic length:(size_t)_magicLen];
    }
    if (_isGzip && !_gzipEnded) {
      _streamFailed = YES;
    }
  }
  dispatch_semaphore_signal(_done);
}

@end

@interface SiarrXmltv : NSObject <RCTBridgeModule, RCTInvalidating>
@end

@implementation SiarrXmltv {
  dispatch_queue_t _writerQueue;
  dispatch_queue_t _readerQueue;
  sqlite3 *_writeDb;
  sqlite3 *_readDb;
  NSString *_dbPath;
  BOOL _cleaned;
  SiarrGuideJob *_active;
}

RCT_EXPORT_MODULE(SiarrXmltv)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (instancetype)init {
  if ((self = [super init])) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{ xmlInitParser(); });
    dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0);
    _writerQueue = dispatch_queue_create("com.siarr.guide.write", attr);
    _readerQueue = dispatch_queue_create("com.siarr.guide.read", attr);
  }
  return self;
}

- (void)invalidate {
  SiarrGuideJob *job = nil;
  @synchronized (self) {
    job = _active;
    _active = nil;
  }
  [job.task cancel];
  dispatch_async(_writerQueue, ^{
    if (self->_writeDb) { sqlite3_close(self->_writeDb); self->_writeDb = NULL; }
  });
  dispatch_async(_readerQueue, ^{
    if (self->_readDb) { sqlite3_close(self->_readDb); self->_readDb = NULL; }
  });
}

#pragma mark - Crypto & Identity

static NSString *sha256Base64(NSString *input) {
  NSData *data = [input dataUsingEncoding:NSUTF8StringEncoding];
  uint8_t digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  return [[NSData dataWithBytes:digest length:sizeof(digest)] base64EncodedStringWithOptions:0];
}

static NSData *loadOrCreateMasterKey(BOOL createIfMissing) {
  NSString *service = NSBundle.mainBundle.bundleIdentifier ?: @"com.siarr.ios";
  NSDictionary *query = @{
    (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService: service,
    (__bridge id)kSecAttrAccount: kGuideKeyAccount,
    (__bridge id)kSecReturnData: @YES
  };
  CFTypeRef result = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  if (status == errSecSuccess && result != NULL) {
    NSData *key = CFBridgingRelease(result);
    if (key.length == 32) return key;
  } else if (result != NULL) {
    CFRelease(result);
  }
  if (!createIfMissing) return nil;

  uint8_t bytes[32];
  if (SecRandomCopyBytes(kSecRandomDefault, sizeof(bytes), bytes) != errSecSuccess) return nil;
  NSData *newKey = [NSData dataWithBytes:bytes length:sizeof(bytes)];
  NSDictionary *base = @{
    (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService: service,
    (__bridge id)kSecAttrAccount: kGuideKeyAccount
  };
  NSDictionary *attrs = @{
    (__bridge id)kSecValueData: newKey,
    (__bridge id)kSecAttrAccessible: (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly
  };
  OSStatus upd = SecItemUpdate((__bridge CFDictionaryRef)base, (__bridge CFDictionaryRef)attrs);
  if (upd == errSecItemNotFound) {
    NSMutableDictionary *item = [base mutableCopy];
    [item addEntriesFromDictionary:attrs];
    upd = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
  }
  return upd == errSecSuccess ? newKey : nil;
}

static void deriveSourceKeys(NSData *masterKey, NSString *source, uint8_t encKey[32], uint8_t macKey[32]) {
  NSData *encMsg = [[@"enc:" stringByAppendingString:source] dataUsingEncoding:NSUTF8StringEncoding];
  NSData *macMsg = [[@"mac:" stringByAppendingString:source] dataUsingEncoding:NSUTF8StringEncoding];
  CCHmac(kCCHmacAlgSHA256, masterKey.bytes, masterKey.length, encMsg.bytes, encMsg.length, encKey);
  CCHmac(kCCHmacAlgSHA256, masterKey.bytes, masterKey.length, macMsg.bytes, macMsg.length, macKey);
}

static BOOL encryptCatalogue(NSString *catalogue, NSString *source, NSString **outMetaB64, NSString **outDataB64) {
  NSData *masterKey = loadOrCreateMasterKey(YES);
  if (!masterKey) return NO;
  NSData *plain = [catalogue dataUsingEncoding:NSUTF8StringEncoding];
  if (!plain) return NO;

  uint8_t encKey[32], macKey[32], iv[16];
  deriveSourceKeys(masterKey, source, encKey, macKey);
  if (SecRandomCopyBytes(kSecRandomDefault, sizeof(iv), iv) != errSecSuccess) return NO;

  size_t outCap = plain.length + kCCBlockSizeAES128;
  NSMutableData *cipher = [NSMutableData dataWithLength:outCap];
  size_t outLen = 0;
  CCCryptorStatus cs = CCCrypt(kCCEncrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding,
                               encKey, sizeof(encKey), iv,
                               plain.bytes, plain.length,
                               cipher.mutableBytes, outCap, &outLen);
  memset_s(encKey, sizeof(encKey), 0, sizeof(encKey));
  if (cs != kCCSuccess) {
    memset_s(macKey, sizeof(macKey), 0, sizeof(macKey));
    return NO;
  }
  cipher.length = outLen;

  uint8_t tag[CC_SHA256_DIGEST_LENGTH];
  CCHmacContext hctx;
  CCHmacInit(&hctx, kCCHmacAlgSHA256, macKey, sizeof(macKey));
  CCHmacUpdate(&hctx, iv, sizeof(iv));
  CCHmacUpdate(&hctx, cipher.bytes, cipher.length);
  CCHmacFinal(&hctx, tag);
  memset_s(macKey, sizeof(macKey), 0, sizeof(macKey));

  NSMutableData *meta = [NSMutableData dataWithBytes:iv length:sizeof(iv)];
  [meta appendBytes:tag length:sizeof(tag)];
  *outMetaB64 = [meta base64EncodedStringWithOptions:0];
  *outDataB64 = [cipher base64EncodedStringWithOptions:0];
  return YES;
}

static NSString *decryptCatalogue(NSString *metaB64, NSString *dataB64, NSString *source) {
  if (!metaB64.length || !dataB64.length) return nil;
  NSData *masterKey = loadOrCreateMasterKey(NO);
  if (!masterKey) return nil;
  NSData *meta = [[NSData alloc] initWithBase64EncodedString:metaB64 options:0];
  NSData *cipher = [[NSData alloc] initWithBase64EncodedString:dataB64 options:0];
  if (meta.length != 16 + CC_SHA256_DIGEST_LENGTH || cipher.length == 0) return nil;

  const uint8_t *iv = (const uint8_t *)meta.bytes;
  const uint8_t *storedTag = iv + 16;

  uint8_t encKey[32], macKey[32], expectedTag[CC_SHA256_DIGEST_LENGTH];
  deriveSourceKeys(masterKey, source, encKey, macKey);

  CCHmacContext hctx;
  CCHmacInit(&hctx, kCCHmacAlgSHA256, macKey, sizeof(macKey));
  CCHmacUpdate(&hctx, iv, 16);
  CCHmacUpdate(&hctx, cipher.bytes, cipher.length);
  CCHmacFinal(&hctx, expectedTag);
  memset_s(macKey, sizeof(macKey), 0, sizeof(macKey));

  if (timingsafe_bcmp(storedTag, expectedTag, CC_SHA256_DIGEST_LENGTH) != 0) {
    memset_s(encKey, sizeof(encKey), 0, sizeof(encKey));
    return nil;
  }

  NSMutableData *plain = [NSMutableData dataWithLength:cipher.length + kCCBlockSizeAES128];
  size_t outLen = 0;
  CCCryptorStatus cs = CCCrypt(kCCDecrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding,
                               encKey, sizeof(encKey), iv,
                               cipher.bytes, cipher.length,
                               plain.mutableBytes, plain.length, &outLen);
  memset_s(encKey, sizeof(encKey), 0, sizeof(encKey));
  if (cs != kCCSuccess) return nil;
  plain.length = outLen;
  return [[NSString alloc] initWithData:plain encoding:NSUTF8StringEncoding];
}

#pragma mark - SQLite Storage

- (NSString *)guideDbPath {
  if (_dbPath) return _dbPath;
  NSFileManager *fm = NSFileManager.defaultManager;
  NSURL *appSupport = [fm URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
  if (!appSupport) appSupport = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
  // Remove any legacy top-level siarr-guide.db* files and store inside a
  // backup-excluded subdirectory so SQLite -wal and -shm files also inherit
  // NSURLIsExcludedFromBackupKey.
  for (NSString *legacyName in @[@"siarr-guide.db", @"siarr-guide.db-wal", @"siarr-guide.db-shm"]) {
    NSURL *legacyUrl = [appSupport URLByAppendingPathComponent:legacyName];
    if ([fm fileExistsAtPath:legacyUrl.path]) {
      [fm removeItemAtURL:legacyUrl error:nil];
    }
  }
  NSURL *dir = [appSupport URLByAppendingPathComponent:@"siarr-guide" isDirectory:YES];
  [fm createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
  [dir setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
  NSURL *fileUrl = [dir URLByAppendingPathComponent:@"siarr-guide.db"];
  _dbPath = fileUrl.path;
  return _dbPath;
}

- (BOOL)ensureWriteDb {
  if (_writeDb) return YES;
  NSString *path = [self guideDbPath];
  if (sqlite3_open_v2(path.UTF8String, &_writeDb,
                      SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX |
                      SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION, NULL) != SQLITE_OK) {
    if (_writeDb) { sqlite3_close(_writeDb); _writeDb = NULL; }
    return NO;
  }
  NSURL *fileUrl = [NSURL fileURLWithPath:path];
  [fileUrl setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
  sqlite3_busy_timeout(_writeDb, 5000);
  const char *schema =
    "PRAGMA journal_mode=WAL;"
    "PRAGMA synchronous=NORMAL;"
    "CREATE TABLE IF NOT EXISTS programmes ("
    "  id INTEGER PRIMARY KEY AUTOINCREMENT,"
    "  batchId INTEGER NOT NULL,"
    "  channel TEXT NOT NULL,"
    "  start INTEGER NOT NULL,"
    "  stop INTEGER NOT NULL,"
    "  title TEXT NOT NULL,"
    "  description TEXT,"
    "  subtitle TEXT"
    ");"
    "CREATE INDEX IF NOT EXISTS index_programmes_batchId_channel_start_stop "
    "  ON programmes (batchId, channel, start, stop);"
    "CREATE TABLE IF NOT EXISTS snapshots ("
    "  owner TEXT PRIMARY KEY NOT NULL,"
    "  source TEXT NOT NULL,"
    "  batchId INTEGER NOT NULL,"
    "  syncedAt INTEGER NOT NULL,"
    "  count INTEGER NOT NULL"
    ");"
    "CREATE TABLE IF NOT EXISTS catalogue_chunks ("
    "  batchId INTEGER NOT NULL,"
    "  part INTEGER NOT NULL,"
    "  data TEXT NOT NULL,"
    "  PRIMARY KEY (batchId, part)"
    ");";
  if (sqlite3_exec(_writeDb, schema, NULL, NULL, NULL) != SQLITE_OK) {
    sqlite3_close(_writeDb);
    _writeDb = NULL;
    return NO;
  }
  return YES;
}

- (BOOL)ensureReadDb {
  if (_readDb) return YES;
  NSString *path = [self guideDbPath];
  if (![NSFileManager.defaultManager fileExistsAtPath:path]) {
    __block BOOL ready = NO;
    dispatch_sync(_writerQueue, ^{ ready = [self ensureWriteDb]; });
    if (!ready) return NO;
  }
  if (sqlite3_open_v2(path.UTF8String, &_readDb,
                      SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, NULL) != SQLITE_OK) {
    if (_readDb) { sqlite3_close(_readDb); _readDb = NULL; }
    return NO;
  }
  sqlite3_busy_timeout(_readDb, 5000);
  return YES;
}

- (BOOL)execSql:(sqlite3 *)db sql:(const char *)sql {
  return sqlite3_exec(db, sql, NULL, NULL, NULL) == SQLITE_OK;
}

- (void)pruneOrphans {
  [self execSql:_writeDb sql:"DELETE FROM programmes WHERE batchId NOT IN (SELECT batchId FROM snapshots);"];
}

- (void)discardBatch:(int64_t)batchId {
  sqlite3_stmt *stmt = NULL;
  const char *sql = "DELETE FROM programmes WHERE batchId = ? AND NOT EXISTS (SELECT 1 FROM snapshots WHERE batchId = ?);";
  if (sqlite3_prepare_v2(_writeDb, sql, -1, &stmt, NULL) == SQLITE_OK) {
    sqlite3_bind_int64(stmt, 1, batchId);
    sqlite3_bind_int64(stmt, 2, batchId);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
}

- (BOOL)insertRows:(NSArray<SiarrGuideRow *> *)rows batchId:(int64_t)batchId {
  if (!rows.count) return YES;
  if (![self execSql:_writeDb sql:"BEGIN IMMEDIATE;"]) return NO;
  sqlite3_stmt *stmt = NULL;
  const char *sql = "INSERT INTO programmes (batchId, channel, start, stop, title, description, subtitle) VALUES (?, ?, ?, ?, ?, ?, ?);";
  BOOL ok = sqlite3_prepare_v2(_writeDb, sql, -1, &stmt, NULL) == SQLITE_OK;
  if (ok) {
    for (SiarrGuideRow *row in rows) {
      sqlite3_reset(stmt);
      sqlite3_clear_bindings(stmt);
      sqlite3_bind_int64(stmt, 1, batchId);
      sqlite3_bind_text(stmt, 2, row->_channel.UTF8String, -1, SQLITE_TRANSIENT);
      sqlite3_bind_int64(stmt, 3, row->_start);
      sqlite3_bind_int64(stmt, 4, row->_stop);
      sqlite3_bind_text(stmt, 5, row->_title.UTF8String, -1, SQLITE_TRANSIENT);
      if (row->_desc) sqlite3_bind_text(stmt, 6, row->_desc.UTF8String, -1, SQLITE_TRANSIENT);
      else sqlite3_bind_null(stmt, 6);
      if (row->_subtitle) sqlite3_bind_text(stmt, 7, row->_subtitle.UTF8String, -1, SQLITE_TRANSIENT);
      else sqlite3_bind_null(stmt, 7);
      if (sqlite3_step(stmt) != SQLITE_DONE) { ok = NO; break; }
    }
    sqlite3_finalize(stmt);
  }
  if (ok) ok = [self execSql:_writeDb sql:"COMMIT;"];
  else [self execSql:_writeDb sql:"ROLLBACK;"];
  return ok;
}

- (NSDictionary *)readSnapshotOnDb:(sqlite3 *)db owner:(NSString *)owner includeCatalogue:(BOOL)includeCatalogue {
  sqlite3_stmt *stmt = NULL;
  const char *sql = "SELECT source, batchId, syncedAt, count FROM snapshots WHERE owner = ?;";
  if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return nil;
  sqlite3_bind_text(stmt, 1, owner.UTF8String, -1, SQLITE_TRANSIENT);
  NSMutableDictionary *snap = nil;
  if (sqlite3_step(stmt) == SQLITE_ROW) {
    const unsigned char *src = sqlite3_column_text(stmt, 0);
    int64_t batchId = sqlite3_column_int64(stmt, 1);
    int64_t syncedAt = sqlite3_column_int64(stmt, 2);
    int count = sqlite3_column_int(stmt, 3);
    snap = [NSMutableDictionary dictionaryWithDictionary:@{
      @"source": src ? [NSString stringWithUTF8String:(const char *)src] : @"",
      @"batchId": @(batchId),
      @"syncedAt": @(syncedAt),
      @"count": @(count)
    }];
  }
  sqlite3_finalize(stmt);
  if (!snap || !includeCatalogue) return snap;

  NSMutableString *data = [NSMutableString string];
  const char *csql = "SELECT data FROM catalogue_chunks WHERE batchId = ? ORDER BY part;";
  if (sqlite3_prepare_v2(db, csql, -1, &stmt, NULL) == SQLITE_OK) {
    sqlite3_bind_int64(stmt, 1, [snap[@"batchId"] longLongValue]);
    while (sqlite3_step(stmt) == SQLITE_ROW) {
      const unsigned char *chunk = sqlite3_column_text(stmt, 0);
      if (chunk) [data appendString:[NSString stringWithUTF8String:(const char *)chunk]];
    }
    sqlite3_finalize(stmt);
  }
  snap[@"catalogue"] = data;
  return snap;
}

- (void)removeOwnerLocked:(NSString *)owner keepBatch:(int64_t)keepBatch {
  NSDictionary *old = [self readSnapshotOnDb:_writeDb owner:owner includeCatalogue:NO];
  if (!old) return;
  int64_t oldBatch = [old[@"batchId"] longLongValue];
  sqlite3_stmt *stmt = NULL;
  if (sqlite3_prepare_v2(_writeDb, "DELETE FROM snapshots WHERE owner = ?;", -1, &stmt, NULL) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, owner.UTF8String, -1, SQLITE_TRANSIENT);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
  if (sqlite3_prepare_v2(_writeDb, "DELETE FROM catalogue_chunks WHERE batchId = ?;", -1, &stmt, NULL) == SQLITE_OK) {
    sqlite3_bind_int64(stmt, 1, oldBatch);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
  }
  if (oldBatch != keepBatch) [self discardBatch:oldBatch];
}

- (BOOL)promoteOwner:(NSString *)owner
          sourceMeta:(NSString *)sourceMeta
             batchId:(int64_t)batchId
        catalogueB64:(NSString *)catalogueB64
            syncedAt:(int64_t)syncedAt
               count:(int)count {
  if (![self execSql:_writeDb sql:"BEGIN IMMEDIATE;"]) return NO;
  [self removeOwnerLocked:owner keepBatch:batchId];

  BOOL ok = YES;
  sqlite3_stmt *stmt = NULL;
  if (sqlite3_prepare_v2(_writeDb, "INSERT INTO snapshots (owner, source, batchId, syncedAt, count) VALUES (?, ?, ?, ?, ?);", -1, &stmt, NULL) == SQLITE_OK) {
    sqlite3_bind_text(stmt, 1, owner.UTF8String, -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, sourceMeta.UTF8String, -1, SQLITE_TRANSIENT);
    sqlite3_bind_int64(stmt, 3, batchId);
    sqlite3_bind_int64(stmt, 4, syncedAt);
    sqlite3_bind_int(stmt, 5, count);
    ok = (sqlite3_step(stmt) == SQLITE_DONE);
    sqlite3_finalize(stmt);
  } else {
    ok = NO;
  }

  if (ok && sqlite3_prepare_v2(_writeDb, "INSERT INTO catalogue_chunks (batchId, part, data) VALUES (?, ?, ?);", -1, &stmt, NULL) == SQLITE_OK) {
    NSUInteger len = catalogueB64.length;
    int part = 0;
    for (NSUInteger off = 0; off < len; off += kCatalogueChunkSize) {
      NSUInteger take = MIN((NSUInteger)kCatalogueChunkSize, len - off);
      NSString *slice = [catalogueB64 substringWithRange:NSMakeRange(off, take)];
      sqlite3_reset(stmt);
      sqlite3_clear_bindings(stmt);
      sqlite3_bind_int64(stmt, 1, batchId);
      sqlite3_bind_int(stmt, 2, part++);
      sqlite3_bind_text(stmt, 3, slice.UTF8String, -1, SQLITE_TRANSIENT);
      if (sqlite3_step(stmt) != SQLITE_DONE) { ok = NO; break; }
    }
    sqlite3_finalize(stmt);
  } else if (ok) {
    ok = NO;
  }

  if (ok) {
    NSMutableArray<NSString *> *expired = [NSMutableArray array];
    if (sqlite3_prepare_v2(_writeDb, "SELECT owner FROM snapshots ORDER BY syncedAt DESC, rowid DESC LIMIT -1 OFFSET 4;", -1, &stmt, NULL) == SQLITE_OK) {
      while (sqlite3_step(stmt) == SQLITE_ROW) {
        const unsigned char *o = sqlite3_column_text(stmt, 0);
        if (o) [expired addObject:[NSString stringWithUTF8String:(const char *)o]];
      }
      sqlite3_finalize(stmt);
    }
    for (NSString *oldOwner in expired) {
      [self removeOwnerLocked:oldOwner keepBatch:0];
    }
  }

  if (ok) ok = [self execSql:_writeDb sql:"COMMIT;"];
  else [self execSql:_writeDb sql:"ROLLBACK;"];
  return ok;
}

#pragma mark - React Native Methods

RCT_EXPORT_METHOD(restore:(NSString *)profile
                  source:(NSString *)source
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(_readerQueue, ^{
    @autoreleasepool {
      double start = monotonicMs();
      if (![self ensureReadDb]) {
        reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
        return;
      }
      NSString *owner = sha256Base64(profile);
      NSDictionary *saved = [self readSnapshotOnDb:self->_readDb owner:owner includeCatalogue:YES];
      if (!saved) { resolve(nil); return; }
      NSString *catalogue = decryptCatalogue(saved[@"source"], saved[@"catalogue"], source);
      if (!catalogue) { resolve(nil); return; }
      resolve(@{
        @"batch": [NSString stringWithFormat:@"%lld", [saved[@"batchId"] longLongValue]],
        @"time": saved[@"syncedAt"],
        @"count": saved[@"count"],
        @"catalogue": catalogue,
        @"restore": @(MAX(0.0, monotonicMs() - start))
      });
    }
  });
}

RCT_EXPORT_METHOD(forget:(NSString *)profile
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  NSString *cancelId = nil;
  @synchronized (self) {
    if (_active && [_active.profile isEqualToString:profile]) cancelId = _active.jobId;
  }
  if (cancelId) [self cancel:cancelId];
  dispatch_async(_writerQueue, ^{
    @autoreleasepool {
      if (![self ensureWriteDb]) {
        reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
        return;
      }
      if ([self execSql:self->_writeDb sql:"BEGIN IMMEDIATE;"]) {
        [self removeOwnerLocked:sha256Base64(profile) keepBatch:0];
        [self execSql:self->_writeDb sql:"COMMIT;"];
      }
      resolve(nil);
    }
  });
}

RCT_EXPORT_METHOD(cancel:(NSString *)jobId) {
  SiarrGuideJob *job = nil;
  @synchronized (self) {
    if (_active && [_active.jobId isEqualToString:jobId]) {
      job = _active;
      _active = nil;
    }
  }
  [job.task cancel];
}

RCT_EXPORT_METHOD(window:(NSString *)profile
                  batch:(NSString *)batch
                  channels:(NSArray<NSString *> *)channels
                  start:(double)start
                  stop:(double)stop
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(_readerQueue, ^{
    @autoreleasepool {
      int64_t batchId = batch.longLongValue;
      if (batchId <= 0 || channels.count > 96 || stop <= start || (stop - start) > 30.0 * kHourMs) {
        reject(@"E_GUIDE_READ", @"Guide window unavailable.", nil);
        return;
      }
      if (![self ensureReadDb]) {
        reject(@"E_GUIDE_READ", @"Guide window unavailable.", nil);
        return;
      }
      NSMutableArray *rows = [NSMutableArray array];
      if (channels.count > 0) {
        NSString *owner = sha256Base64(profile);
        NSDictionary *header = [self readSnapshotOnDb:self->_readDb owner:owner includeCatalogue:NO];
        if (header && [header[@"batchId"] longLongValue] == batchId) {
          NSMutableString *placeholders = [NSMutableString string];
          for (NSUInteger i = 0; i < channels.count; i++) {
            if (i > 0) [placeholders appendString:@","];
            [placeholders appendString:@"?"];
          }
          NSString *sql = [NSString stringWithFormat:
            @"SELECT channel, start, stop, title, description, subtitle FROM programmes "
            @"WHERE batchId = ? AND channel IN (%@) AND ? < ? AND start < ? AND stop > ? "
            @"ORDER BY channel, start LIMIT 16384;", placeholders];
          sqlite3_stmt *stmt = NULL;
          if (sqlite3_prepare_v2(self->_readDb, sql.UTF8String, -1, &stmt, NULL) == SQLITE_OK) {
            int col = 1;
            sqlite3_bind_int64(stmt, col++, batchId);
            for (NSString *ch in channels) {
              sqlite3_bind_text(stmt, col++, ch.UTF8String, -1, SQLITE_TRANSIENT);
            }
            int64_t startMs = (int64_t)start;
            int64_t stopMs = (int64_t)stop;
            sqlite3_bind_int64(stmt, col++, startMs);
            sqlite3_bind_int64(stmt, col++, stopMs);
            sqlite3_bind_int64(stmt, col++, stopMs);
            sqlite3_bind_int64(stmt, col++, startMs);
            while (sqlite3_step(stmt) == SQLITE_ROW) {
              const unsigned char *c = sqlite3_column_text(stmt, 0);
              int64_t s = sqlite3_column_int64(stmt, 1);
              int64_t e = sqlite3_column_int64(stmt, 2);
              const unsigned char *t = sqlite3_column_text(stmt, 3);
              const unsigned char *d = sqlite3_column_text(stmt, 4);
              const unsigned char *sub = sqlite3_column_text(stmt, 5);
              [rows addObject:@[
                c ? [NSString stringWithUTF8String:(const char *)c] : @"",
                @(s),
                @(e),
                t ? [NSString stringWithUTF8String:(const char *)t] : @"",
                d ? [NSString stringWithUTF8String:(const char *)d] : NSNull.null,
                sub ? [NSString stringWithUTF8String:(const char *)sub] : NSNull.null
              ]];
            }
            sqlite3_finalize(stmt);
          }
        }
      }
      NSData *json = [NSJSONSerialization dataWithJSONObject:rows options:0 error:nil];
      if (!json) {
        reject(@"E_GUIDE_READ", @"Guide window unavailable.", nil);
        return;
      }
      resolve([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding]);
    }
  });
}

RCT_EXPORT_METHOD(sync:(NSString *)jobId
                  profile:(NSString *)profile
                  source:(NSString *)source
                  catalogue:(NSString *)catalogue
                  url:(NSString *)urlStr
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  SiarrGuideJob *job = [[SiarrGuideJob alloc] init];
  job.jobId = jobId;
  job.profile = profile;
  SiarrGuideJob *previous = nil;
  @synchronized (self) {
    previous = _active;
    _active = job;
  }
  [previous.task cancel];

  dispatch_async(_writerQueue, ^{
    @autoreleasepool {
      double started = monotonicMs();
      BOOL (^isActive)(void) = ^BOOL {
        @synchronized (self) { return self->_active == job; }
      };
      int64_t batchId = 0;
      BOOL committed = NO;

      @try {
        if (!isActive() || ![self ensureWriteDb]) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        if (!self->_cleaned) {
          [self pruneOrphans];
          self->_cleaned = YES;
        }
        uint64_t rnd = 0;
        if (SecRandomCopyBytes(kSecRandomDefault, sizeof(rnd), &rnd) != errSecSuccess) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        batchId = (int64_t)(rnd >> 1);
        if (batchId < 1) batchId = 1;

        if (catalogue.length == 0 || catalogue.length > 12000000) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        NSData *catData = [catalogue dataUsingEncoding:NSUTF8StringEncoding];
        NSDictionary *catObj = catData ? [NSJSONSerialization JSONObjectWithData:catData options:0 error:nil] : nil;
        NSArray *channels = [catObj isKindOfClass:[NSDictionary class]] ? catObj[@"channels"] : nil;
        if (![channels isKindOfClass:[NSArray class]] || channels.count < 1 || channels.count > 25000) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        NSMutableSet<NSString *> *ids = [NSMutableSet setWithCapacity:channels.count];
        for (id ch in channels) {
          if (![ch isKindOfClass:[NSDictionary class]]) continue;
          id epg = ch[@"epg"];
          if ([epg isKindOfClass:[NSString class]]) {
            NSString *k = ((NSString *)epg).lowercaseString;
            if (k.length >= 1 && k.length <= 512) [ids addObject:k];
          }
        }

        double connectMs = 0, readMs = 0, insertMs = 0, parseMs = 0;
        int count = 0;

        if (ids.count > 0) {
          NSURL *url = [NSURL URLWithString:urlStr];
          NSString *scheme = url.scheme.lowercaseString;
          if (!url || (![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"https"])) {
            reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
            return;
          }

          SiarrXmltvStreamHandler *handler = [[SiarrXmltvStreamHandler alloc] init];
          handler->_done = dispatch_semaphore_create(0);
          handler->_requestStartMs = monotonicMs();

          int64_t nowMs = (int64_t)([NSDate date].timeIntervalSince1970 * 1000.0);
          __block double totalInsertMs = 0;

          handler->_channelIds = ids;
          handler->_batch = [NSMutableArray arrayWithCapacity:kBatchSize];
          handler->_textBuf = [NSMutableString stringWithCapacity:256];
          handler->_earliestMs = nowMs - 6 * kHourMs;
          handler->_latestMs = nowMs + 72 * kHourMs;
          handler->_isActive = isActive;
          handler->_flushBatch = ^BOOL(NSArray<SiarrGuideRow *> *rows) {
            double t0 = monotonicMs();
            BOOL ok = [self insertRows:rows batchId:batchId];
            totalInsertMs += (monotonicMs() - t0);
            return ok;
          };

          xmlSAXHandler sax;
          memset(&sax, 0, sizeof(sax));
          sax.initialized = XML_SAX2_MAGIC;
          sax.startElementNs = onStartElementNs;
          sax.endElementNs = onEndElementNs;
          sax.characters = onCharacters;
          sax.cdataBlock = onCharacters;
          sax.resolveEntity = onResolveEntity;
          sax.error = onXmlError;
          sax.fatalError = onXmlError;

          xmlParserCtxtPtr ctxt = xmlCreatePushParserCtxt(&sax, (__bridge void *)handler, NULL, 0, NULL);
          if (!ctxt) {
            reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
            return;
          }
          xmlCtxtUseOptions(ctxt, XML_PARSE_NONET | XML_PARSE_COMPACT);
          handler->_ctxt = ctxt;

          NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
          cfg.HTTPCookieStorage = nil;
          cfg.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
          cfg.URLCredentialStorage = nil;
          cfg.URLCache = nil;
          cfg.timeoutIntervalForRequest = 30.0;
          cfg.timeoutIntervalForResource = 180.0;

          NSOperationQueue *delegateQueue = [[NSOperationQueue alloc] init];
          delegateQueue.maxConcurrentOperationCount = 1;
          NSURLSession *session = [NSURLSession sessionWithConfiguration:cfg delegate:handler delegateQueue:delegateQueue];

          NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
          [req setValue:@"application/xml, text/xml, application/gzip, */*" forHTTPHeaderField:@"Accept"];
          [req setValue:@"gzip" forHTTPHeaderField:@"Accept-Encoding"];

          NSURLSessionDataTask *task = [session dataTaskWithRequest:req];
          job.task = task;
          if (!isActive()) {
            [session invalidateAndCancel];
            xmlFreeParserCtxt(ctxt);
            handler->_ctxt = NULL;
            reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
            return;
          }

          double parseStart = monotonicMs();
          [task resume];
          dispatch_semaphore_wait(handler->_done, DISPATCH_TIME_FOREVER);
          [session finishTasksAndInvalidate];

          BOOL parseOk = !handler->_streamFailed && !handler->_parseFailed && isActive();
          if (parseOk) {
            int rc = xmlParseChunk(ctxt, NULL, 0, 1);
            if (rc != 0 || !ctxt->wellFormed || handler->_parseFailed || !handler->_sawRoot || handler->_depth != 0) {
              parseOk = NO;
            }
          }
          if (parseOk && handler->_batch.count > 0) {
            parseOk = handler->_flushBatch(handler->_batch);
            [handler->_batch removeAllObjects];
          }
          count = handler->_count;
          connectMs = handler->_connectMs;
          readMs = handler->_readMs;
          insertMs = totalInsertMs;
          parseMs = MAX(0.0, monotonicMs() - parseStart - readMs - insertMs);
          xmlFreeParserCtxt(ctxt);
          handler->_ctxt = NULL;

          if (!parseOk) {
            reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
            return;
          }
        }

        double beforePublish = monotonicMs();
        NSString *metaB64 = nil, *dataB64 = nil;
        if (!encryptCatalogue(catalogue, source, &metaB64, &dataB64) || !isActive()) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        NSString *owner = sha256Base64(profile);
        if (count == 0) {
          NSDictionary *previousSnap = [self readSnapshotOnDb:self->_writeDb owner:owner includeCatalogue:YES];
          if (previousSnap && [previousSnap[@"count"] intValue] > 0 &&
              decryptCatalogue(previousSnap[@"source"], previousSnap[@"catalogue"], source) != nil) {
            reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
            return;
          }
        }
        if (!isActive()) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        int64_t syncedAt = (int64_t)([NSDate date].timeIntervalSince1970 * 1000.0);
        if (![self promoteOwner:owner sourceMeta:metaB64 batchId:batchId catalogueB64:dataB64 syncedAt:syncedAt count:count]) {
          reject(@"E_GUIDE", @"Live TV guide operation failed.", nil);
          return;
        }
        committed = YES;
        resolve(@{
          @"batch": [NSString stringWithFormat:@"%lld", batchId],
          @"time": @(syncedAt),
          @"count": @(count),
          @"connect": @(connectMs),
          @"read": @(readMs),
          @"parse": @(parseMs),
          @"insert": @(insertMs),
          @"publish": @(MAX(0.0, monotonicMs() - beforePublish)),
          @"total": @(MAX(0.0, monotonicMs() - started))
        });
      } @finally {
        @synchronized (self) {
          if (self->_active == job) self->_active = nil;
        }
        if (!committed && batchId > 0 && self->_writeDb) {
          [self discardBatch:batchId];
        }
      }
    }
  });
}

@end
