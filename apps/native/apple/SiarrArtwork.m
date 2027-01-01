#import <CommonCrypto/CommonDigest.h>
#import <ImageIO/ImageIO.h>
#import <Network/Network.h>
#import <UIKit/UIKit.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTImageURLLoader.h>
#import <React/RCTInvalidating.h>

static const int64_t kSiarrArtworkMaxImage = 4LL * 1024LL * 1024LL;
static const NSInteger kSiarrArtworkMaxKeys = 16384;
static const int64_t kSiarrArtworkDayMs = 86400000LL;
static NSString *const kSiarrArtworkErrorDomain = @"SiarrArtwork";

static NSString *siarrSha256Hex(NSString *input) {
  NSData *data = [input dataUsingEncoding:NSUTF8StringEncoding];
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  char hex[CC_SHA256_DIGEST_LENGTH * 2 + 1];
  static const char digits[] = "0123456789abcdef";
  for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) {
    hex[i * 2] = digits[(digest[i] >> 4) & 0x0f];
    hex[i * 2 + 1] = digits[digest[i] & 0x0f];
  }
  hex[CC_SHA256_DIGEST_LENGTH * 2] = '\0';
  return [NSString stringWithUTF8String:hex];
}

static NSString *siarrNormalizeOriginAndPath(NSString *scheme, NSString *host, NSNumber *port, NSString *encodedPath) {
  NSString *lcScheme = scheme.lowercaseString;
  NSString *lcHost = host.lowercaseString;
  if (!([lcScheme isEqualToString:@"http"] || [lcScheme isEqualToString:@"https"]) || !lcHost.length) return nil;
  NSString *hostPart = [lcHost containsString:@":"] && ![lcHost hasPrefix:@"["]
    ? [NSString stringWithFormat:@"[%@]", lcHost] : lcHost;
  BOOL omitPort = !port
    || ([lcScheme isEqualToString:@"http"] && port.integerValue == 80)
    || ([lcScheme isEqualToString:@"https"] && port.integerValue == 443);
  NSString *path = encodedPath ?: @"";
  while ([path hasSuffix:@"/"]) path = [path substringToIndex:path.length - 1];
  if (omitPort) return [NSString stringWithFormat:@"%@://%@%@", lcScheme, hostPart, path];
  return [NSString stringWithFormat:@"%@://%@:%ld%@", lcScheme, hostPart, (long)port.integerValue, path];
}

#pragma mark - Profile & URL Canonicalization

@interface SiarrArtworkProfile : NSObject
@property (nonatomic, copy, readonly) NSString *scope;
@property (nonatomic, copy, readonly) NSString *baseHash;
- (nullable instancetype)initWithScope:(NSString *)scopeHash baseUrl:(NSString *)baseUrl;
- (NSString *)scanKeyForPolicy:(NSString *)policy;
- (nullable NSString *)keyForURL:(NSURL *)url warm:(BOOL)warm;
- (BOOL)isTrickplayURL:(NSURL *)url;
@end

@implementation SiarrArtworkProfile

static NSRegularExpression *siarrItemImageRegex(void) {
  static NSRegularExpression *regex;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    regex = [NSRegularExpression regularExpressionWithPattern:
      @"/Items/[A-Za-z0-9_-]+/Images/(Primary|Thumb|Backdrop|Logo|Banner|Art|Chapter)(?:/[0-9]+)?$"
      options:NSRegularExpressionCaseInsensitive error:nil];
  });
  return regex;
}

static NSRegularExpression *siarrTrickplayRegex(void) {
  static NSRegularExpression *regex;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    regex = [NSRegularExpression regularExpressionWithPattern:
      @"/Videos/[A-Za-z0-9_-]+/Trickplay/[0-9]+/[0-9]+\\.jpg$"
      options:NSRegularExpressionCaseInsensitive error:nil];
  });
  return regex;
}

static NSSet<NSString *> *siarrWarmTypes(void) {
  static NSSet<NSString *> *types;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ types = [NSSet setWithObjects:@"primary", @"thumb", nil]; });
  return types;
}

static NSSet<NSString *> *siarrCredentialParams(void) {
  static NSSet<NSString *> *params;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    params = [NSSet setWithObjects:@"apikey", @"token", @"accesstoken", @"xembytoken", @"xmediabrowsertoken", nil];
  });
  return params;
}

- (nullable instancetype)initWithScope:(NSString *)scopeHash baseUrl:(NSString *)baseUrl {
  if (!scopeHash.length || !baseUrl.length) return nil;
  NSURLComponents *comp = [NSURLComponents componentsWithString:baseUrl];
  if (!comp || comp.user.length || comp.password.length || comp.percentEncodedQuery || comp.percentEncodedFragment) return nil;
  NSString *normalized = siarrNormalizeOriginAndPath(comp.scheme, comp.host, comp.port, comp.percentEncodedPath);
  if (!normalized.length) return nil;
  if ((self = [super init])) {
    _scope = [scopeHash copy];
    _baseHash = [siarrSha256Hex(normalized) copy];
  }
  return self;
}

- (NSString *)scanKeyForPolicy:(NSString *)policy {
  return siarrSha256Hex([NSString stringWithFormat:@"%@/%@/%@", _scope, _baseHash, policy ?: @""]);
}

- (BOOL)isTrickplayURL:(NSURL *)url {
  if (!url) return NO;
  NSURLComponents *comp = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
  if (!comp || comp.user.length || comp.password.length || comp.percentEncodedFragment) return NO;
  NSString *encodedPath = comp.percentEncodedPath ?: @"";
  NSTextCheckingResult *match = [siarrTrickplayRegex() firstMatchInString:encodedPath options:0 range:NSMakeRange(0, encodedPath.length)];
  if (!match) return NO;
  NSString *prefixPath = [encodedPath substringToIndex:match.range.location];
  NSString *server = siarrNormalizeOriginAndPath(comp.scheme, comp.host, comp.port, prefixPath);
  return server != nil && [siarrSha256Hex(server) isEqualToString:_baseHash];
}

- (nullable NSString *)keyForURL:(NSURL *)url warm:(BOOL)warm {
  if (!url) return nil;
  NSURLComponents *comp = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
  if (!comp || comp.user.length || comp.password.length || comp.percentEncodedFragment) return nil;
  NSString *encodedPath = comp.percentEncodedPath ?: @"";
  NSTextCheckingResult *match = [siarrItemImageRegex() firstMatchInString:encodedPath options:0 range:NSMakeRange(0, encodedPath.length)];
  if (!match || match.numberOfRanges < 2) return nil;
  NSString *kind = [encodedPath substringWithRange:[match rangeAtIndex:1]].lowercaseString;
  if (warm && ![siarrWarmTypes() containsObject:kind]) return nil;

  NSString *prefixPath = [encodedPath substringToIndex:match.range.location];
  NSString *server = siarrNormalizeOriginAndPath(comp.scheme, comp.host, comp.port, prefixPath);
  if (!server || ![siarrSha256Hex(server) isEqualToString:_baseHash]) return nil;

  NSString *fullPath = siarrNormalizeOriginAndPath(comp.scheme, comp.host, comp.port, encodedPath);
  if (!fullPath) return nil;
  NSURLComponents *canon = [NSURLComponents componentsWithString:fullPath];
  NSArray<NSURLQueryItem *> *items = comp.queryItems;
  if (items.count) {
    NSMutableDictionary<NSString *, NSMutableArray<NSURLQueryItem *> *> *grouped = [NSMutableDictionary dictionary];
    NSSet<NSString *> *creds = siarrCredentialParams();
    for (NSURLQueryItem *item in items) {
      NSString *stripped = [[item.name.lowercaseString stringByReplacingOccurrencesOfString:@"_" withString:@""]
        stringByReplacingOccurrencesOfString:@"-" withString:@""];
      if ([creds containsObject:stripped]) continue;
      NSMutableArray<NSURLQueryItem *> *bucket = grouped[item.name];
      if (!bucket) {
        bucket = [NSMutableArray array];
        grouped[item.name] = bucket;
      }
      [bucket addObject:item];
    }
    NSArray<NSString *> *sortedNames = [grouped.allKeys sortedArrayUsingSelector:@selector(compare:)];
    NSMutableArray<NSURLQueryItem *> *ordered = [NSMutableArray array];
    for (NSString *name in sortedNames) [ordered addObjectsFromArray:grouped[name]];
    canon.queryItems = ordered.count ? ordered : nil;
  } else {
    canon.queryItems = nil;
  }
  NSString *canonicalStr = canon.URL.absoluteString;
  if (!canonicalStr.length) return nil;
  return [NSString stringWithFormat:@"%@.%@", _scope, siarrSha256Hex(canonicalStr)];
}

@end

#pragma mark - On-disk Rolling & Regular LRU Store

@interface SiarrArtworkImage : NSObject
@property (nonatomic, strong, readonly) NSData *data;
@property (nonatomic, copy, readonly) NSString *type;
- (instancetype)initWithData:(NSData *)data type:(NSString *)type;
@end

@implementation SiarrArtworkImage
- (instancetype)initWithData:(NSData *)data type:(NSString *)type {
  if ((self = [super init])) {
    _data = data;
    _type = [type copy];
  }
  return self;
}
@end

@interface SiarrArtworkEntry : NSObject
@property (nonatomic, copy) NSString *path;
@property (nonatomic, copy) NSString *type;
@property (nonatomic, assign) int64_t size;
@property (nonatomic, assign) BOOL rolling;
@end

@implementation SiarrArtworkEntry
@end

@interface SiarrArtworkScan : NSObject
@property (nonatomic, assign) int64_t checkedAt;
@property (nonatomic, strong) NSSet<NSString *> *keys;
@end

@implementation SiarrArtworkScan
- (instancetype)initWithCheckedAt:(int64_t)checkedAt keys:(NSSet<NSString *> *)keys {
  if ((self = [super init])) {
    _checkedAt = checkedAt;
    _keys = keys ?: [NSSet set];
  }
  return self;
}
@end

@interface SiarrArtworkStore : NSObject {
  NSString *_directory;
  NSMutableOrderedSet<NSString *> *_order;
  NSMutableDictionary<NSString *, SiarrArtworkEntry *> *_entries;
  BOOL _loaded;
  int64_t _total;
  int64_t _rollingSize;
  int64_t _scanned;
  int64_t _limit;
}
- (instancetype)initWithDirectory:(NSString *)directory;
- (BOOL)resize:(int64_t)bytes error:(NSError **)error;
- (BOOL)hasSpace;
- (void)startScan;
- (BOOL)scanFull;
- (BOOL)warmKey:(NSString *)key rolling:(BOOL)rolling image:(nullable SiarrArtworkImage *)image error:(NSError **)error;
- (nullable SiarrArtworkImage *)readKey:(NSString *)key rolling:(BOOL)rolling;
- (BOOL)putKey:(NSString *)key image:(SiarrArtworkImage *)image rolling:(BOOL)rolling error:(NSError **)error;
- (void)promoteKeys:(NSSet<NSString *> *)keys;
- (void)reconcileScope:(NSString *)scope eligible:(NSArray<NSString *> *)eligible;
- (SiarrArtworkScan *)scanForProfile:(SiarrArtworkProfile *)profile policy:(NSString *)policy;
- (SiarrArtworkScan *)saveScanForProfile:(SiarrArtworkProfile *)profile policy:(NSString *)policy keys:(NSArray<NSString *> *)keys;
- (BOOL)clearScope:(NSString *)scope error:(NSError **)error;
- (NSDictionary<NSString *, NSNumber *> *)statsForScope:(NSString *)scope error:(NSError **)error;
@end

@implementation SiarrArtworkStore

static NSRegularExpression *siarrFilenameRegex(void) {
  static NSRegularExpression *regex;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    regex = [NSRegularExpression regularExpressionWithPattern:
      @"^([0-9a-f]{64}\\.[0-9a-f]{64})\\.([rn])\\.(jpeg|png|webp)$"
      options:0 error:nil];
  });
  return regex;
}

static NSRegularExpression *siarrHex64Regex(void) {
  static NSRegularExpression *regex;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    regex = [NSRegularExpression regularExpressionWithPattern:@"^[0-9a-f]{64}$" options:0 error:nil];
  });
  return regex;
}

static int64_t siarrNowMs(void) {
  return (int64_t)([NSDate date].timeIntervalSince1970 * 1000.0);
}

static int64_t siarrFileSize(NSString *path) {
  NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:path error:nil];
  if (!attrs || ![attrs[NSFileType] isEqualToString:NSFileTypeRegular]) return -1;
  return [attrs[NSFileSize] longLongValue];
}

- (instancetype)initWithDirectory:(NSString *)directory {
  if ((self = [super init])) {
    _directory = [directory copy];
    _order = [NSMutableOrderedSet orderedSet];
    _entries = [NSMutableDictionary dictionary];
    _limit = 500LL * 1024LL * 1024LL;
  }
  return self;
}

- (BOOL)ensureDirectory:(NSError **)error {
  return [[NSFileManager defaultManager] createDirectoryAtPath:_directory withIntermediateDirectories:YES attributes:nil error:error];
}

- (NSString *)pathForKey:(NSString *)key rolling:(BOOL)rolling type:(NSString *)type {
  return [_directory stringByAppendingPathComponent:
    [NSString stringWithFormat:@"%@.%@.%@", key, rolling ? @"r" : @"n", type]];
}

- (NSString *)manifestPathForScope:(NSString *)scope {
  return [_directory stringByAppendingPathComponent:[scope stringByAppendingString:@".rolling"]];
}

- (void)addEntry:(SiarrArtworkEntry *)entry forKey:(NSString *)key {
  [_order removeObject:key];
  [_order addObject:key];
  _entries[key] = entry;
  _total += entry.size;
  if (entry.rolling) _rollingSize += entry.size;
}

- (void)subtractEntry:(SiarrArtworkEntry *)entry {
  _total -= entry.size;
  if (entry.rolling) _rollingSize -= entry.size;
}

- (BOOL)deleteEntry:(SiarrArtworkEntry *)entry forKey:(NSString *)key error:(NSError **)error {
  NSFileManager *fm = [NSFileManager defaultManager];
  NSError *rmErr = nil;
  if ([fm fileExistsAtPath:entry.path] && ![fm removeItemAtPath:entry.path error:&rmErr]) {
    if ([fm fileExistsAtPath:entry.path]) {
      if (error) *error = rmErr;
      return NO;
    }
  }
  [self subtractEntry:entry];
  [_entries removeObjectForKey:key];
  [_order removeObject:key];
  return YES;
}

- (BOOL)protectKey:(NSString *)key entry:(SiarrArtworkEntry *)entry rolling:(BOOL)rolling error:(NSError **)error {
  if (entry.rolling == rolling) return YES;
  NSString *target = [self pathForKey:key rolling:rolling type:entry.type];
  if (rename(entry.path.fileSystemRepresentation, target.fileSystemRepresentation) != 0) {
    if (![[NSFileManager defaultManager] fileExistsAtPath:entry.path]) {
      [self subtractEntry:entry];
      [_entries removeObjectForKey:key];
      [_order removeObject:key];
      return YES;
    }
    if (error) {
      *error = [NSError errorWithDomain:kSiarrArtworkErrorDomain code:1 userInfo:@{ NSLocalizedDescriptionKey: @"Cannot update artwork protection" }];
    }
    return NO;
  }
  entry.path = target;
  entry.rolling = rolling;
  _rollingSize += rolling ? entry.size : -entry.size;
  return YES;
}

- (void)trim {
  while (_rollingSize > _limit / 2) {
    NSString *demoteKey = nil;
    SiarrArtworkEntry *demoteEntry = nil;
    for (NSString *key in _order) {
      SiarrArtworkEntry *e = _entries[key];
      if (e.rolling) {
        demoteKey = key;
        demoteEntry = e;
        break;
      }
    }
    if (!demoteKey) break;
    if (![self protectKey:demoteKey entry:demoteEntry rolling:NO error:nil]) break;
  }
  if (_total <= _limit) return;
  NSArray<NSString *> *snapshot = [_order.array copy];
  for (NSString *key in snapshot) {
    if (_total <= _limit) break;
    SiarrArtworkEntry *entry = _entries[key];
    if (entry && !entry.rolling) {
      [self deleteEntry:entry forKey:key error:nil];
    }
  }
}

- (BOOL)load:(NSError **)error {
  if (_loaded) return YES;
  if (![self ensureDirectory:error]) return NO;
  NSFileManager *fm = [NSFileManager defaultManager];
  NSArray<NSURL *> *urls = [fm contentsOfDirectoryAtURL:[NSURL fileURLWithPath:_directory]
                             includingPropertiesForKeys:@[NSURLIsRegularFileKey, NSURLContentModificationDateKey, NSURLFileSizeKey]
                                                options:0
                                                  error:error];
  if (!urls) return NO;

  NSMutableArray<NSDictionary *> *items = [NSMutableArray arrayWithCapacity:urls.count];
  for (NSURL *url in urls) {
    NSNumber *isReg = nil;
    [url getResourceValue:&isReg forKey:NSURLIsRegularFileKey error:nil];
    if (!isReg.boolValue) continue;
    NSString *name = url.lastPathComponent;
    if ([name isEqualToString:@"incoming"]) {
      [fm removeItemAtURL:url error:nil];
      continue;
    }
    NSDate *mtime = nil;
    [url getResourceValue:&mtime forKey:NSURLContentModificationDateKey error:nil];
    NSNumber *size = nil;
    [url getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
    [items addObject:@{
      @"path": url.path,
      @"name": name,
      @"mtime": @(mtime ? mtime.timeIntervalSince1970 : 0.0),
      @"size": size ?: @0
    }];
  }

  [items sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
    return [a[@"mtime"] compare:b[@"mtime"]];
  }];

  NSRegularExpression *re = siarrFilenameRegex();
  for (NSDictionary *item in items) {
    NSString *name = item[@"name"];
    NSString *path = item[@"path"];
    NSTextCheckingResult *match = [re firstMatchInString:name options:0 range:NSMakeRange(0, name.length)];
    if (!match || match.numberOfRanges < 4) {
      if (![name hasSuffix:@".rolling"]) [fm removeItemAtPath:path error:nil];
      continue;
    }
    int64_t size = [item[@"size"] longLongValue];
    if (size < 1 || size > kSiarrArtworkMaxImage) {
      [fm removeItemAtPath:path error:nil];
      continue;
    }
    NSString *key = [name substringWithRange:[match rangeAtIndex:1]];
    BOOL rolling = [[name substringWithRange:[match rangeAtIndex:2]] isEqualToString:@"r"];
    NSString *type = [name substringWithRange:[match rangeAtIndex:3]];
    SiarrArtworkEntry *existing = _entries[key];
    if (existing) [self deleteEntry:existing forKey:key error:nil];
    SiarrArtworkEntry *entry = [[SiarrArtworkEntry alloc] init];
    entry.path = path;
    entry.type = type;
    entry.size = size;
    entry.rolling = rolling;
    [self addEntry:entry forKey:key];
  }
  _loaded = YES;
  return YES;
}

- (void)pruneMissing {
  NSArray<NSString *> *snapshot = [_order.array copy];
  for (NSString *key in snapshot) {
    SiarrArtworkEntry *entry = _entries[key];
    if (entry && siarrFileSize(entry.path) != entry.size) {
      [self deleteEntry:entry forKey:key error:nil];
    }
  }
}

- (BOOL)resize:(int64_t)bytes error:(NSError **)error {
  if (_loaded) [self pruneMissing];
  else if (![self load:error]) return NO;
  [self startScan];
  _limit = bytes;
  [self trim];
  return YES;
}

- (BOOL)hasSpace {
  NSURL *url = [NSURL fileURLWithPath:_directory];
  if (![[NSFileManager defaultManager] fileExistsAtPath:_directory]) {
    url = [NSURL fileURLWithPath:[_directory stringByDeletingLastPathComponent]];
  }
  NSNumber *avail = nil;
  if ([url getResourceValue:&avail forKey:NSURLVolumeAvailableCapacityForImportantUsageKey error:nil] && avail) {
    return avail.longLongValue >= kSiarrArtworkMaxImage;
  }
  NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfFileSystemForPath:url.path error:nil];
  NSNumber *freeSize = attrs[NSFileSystemFreeSize];
  return !freeSize || freeSize.longLongValue >= kSiarrArtworkMaxImage;
}

- (void)startScan { _scanned = 0; }
- (BOOL)scanFull { return _scanned >= _limit / 2; }

- (BOOL)admitSize:(int64_t)size {
  _scanned += size;
  return _scanned <= _limit / 2;
}

- (BOOL)warmKey:(NSString *)key rolling:(BOOL)rolling image:(nullable SiarrArtworkImage *)image error:(NSError **)error {
  if (rolling && [self scanFull]) return NO;
  SiarrArtworkEntry *entry = _entries[key];
  if (entry) {
    if (siarrFileSize(entry.path) != entry.size) {
      [self deleteEntry:entry forKey:key error:nil];
    } else {
      if (rolling && [self admitSize:entry.size] && !entry.rolling) {
        [self protectKey:key entry:entry rolling:YES error:nil];
        [self trim];
      }
      return YES;
    }
  }
  if (!image || (rolling && ![self admitSize:(int64_t)image.data.length])) return NO;
  return [self putKey:key image:image rolling:rolling error:error];
}

- (nullable SiarrArtworkImage *)readKey:(NSString *)key rolling:(BOOL)rolling {
  SiarrArtworkEntry *entry = _entries[key];
  if (!entry) return nil;
  NSData *data = siarrFileSize(entry.path) == entry.size ? [NSData dataWithContentsOfFile:entry.path] : nil;
  if (!data || (int64_t)data.length != entry.size) {
    [self deleteEntry:entry forKey:key error:nil];
    return nil;
  }
  // Touch LRU order and mtime
  [_order removeObject:key];
  [_order addObject:key];
  [[NSFileManager defaultManager] setAttributes:@{ NSFileModificationDate: [NSDate date] } ofItemAtPath:entry.path error:nil];
  if (rolling && !entry.rolling) {
    if ([self protectKey:key entry:entry rolling:YES error:nil]) [self trim];
  }
  return [[SiarrArtworkImage alloc] initWithData:data type:entry.type];
}

- (BOOL)putKey:(NSString *)key image:(SiarrArtworkImage *)image rolling:(BOOL)rolling error:(NSError **)error {
  int64_t size = (int64_t)image.data.length;
  int64_t cap = MIN(kSiarrArtworkMaxImage, _limit);
  if (size < 1 || size > cap) return NO;
  if (![self ensureDirectory:error]) return NO;
  if (![self hasSpace]) {
    if (error) {
      *error = [NSError errorWithDomain:kSiarrArtworkErrorDomain code:2 userInfo:@{ NSLocalizedDescriptionKey: @"Insufficient space for artwork" }];
    }
    return NO;
  }
  NSString *temp = [_directory stringByAppendingPathComponent:@"incoming"];
  if (![image.data writeToFile:temp options:0 error:error]) {
    [[NSFileManager defaultManager] removeItemAtPath:temp error:nil];
    return NO;
  }
  SiarrArtworkEntry *old = _entries[key];
  BOOL keep = rolling || (old && old.rolling);
  NSString *target = [self pathForKey:key rolling:keep type:image.type];
  if (rename(temp.fileSystemRepresentation, target.fileSystemRepresentation) != 0) {
    [[NSFileManager defaultManager] removeItemAtPath:temp error:nil];
    if (error) {
      *error = [NSError errorWithDomain:kSiarrArtworkErrorDomain code:3 userInfo:@{ NSLocalizedDescriptionKey: @"Cannot publish artwork file" }];
    }
    return NO;
  }
  if (old) {
    if (![old.path isEqualToString:target]) [[NSFileManager defaultManager] removeItemAtPath:old.path error:nil];
    [self subtractEntry:old];
  }
  SiarrArtworkEntry *entry = [[SiarrArtworkEntry alloc] init];
  entry.path = target;
  entry.type = image.type;
  entry.size = size;
  entry.rolling = keep;
  [self addEntry:entry forKey:key];
  [self trim];
  return _entries[key] != nil;
}

- (void)promoteKeys:(NSSet<NSString *> *)keys {
  for (NSString *key in keys) {
    SiarrArtworkEntry *entry = _entries[key];
    if (entry) [self protectKey:key entry:entry rolling:YES error:nil];
  }
  [self trim];
}

- (void)reconcileScope:(NSString *)scope eligible:(NSArray<NSString *> *)eligible {
  NSString *prefix = [scope stringByAppendingString:@"."];
  NSMutableDictionary<NSString *, SiarrArtworkEntry *> *cached = [NSMutableDictionary dictionary];
  for (NSString *key in _entries) {
    if ([key hasPrefix:prefix]) cached[key] = _entries[key];
  }
  NSMutableSet<NSString *> *keep = [NSMutableSet set];
  int64_t remaining = _limit / 2;
  for (NSString *key in eligible) {
    SiarrArtworkEntry *entry = cached[key];
    if (!entry) continue;
    if (entry.size > remaining) break;
    remaining -= entry.size;
    [keep addObject:key];
  }
  for (NSString *key in cached) {
    [self protectKey:key entry:cached[key] rolling:[keep containsObject:key] error:nil];
  }
  [self trim];
}

- (SiarrArtworkScan *)scanForProfile:(SiarrArtworkProfile *)profile policy:(NSString *)policy {
  NSString *path = [self manifestPathForScope:profile.scope];
  int64_t len = siarrFileSize(path);
  if (len < 1 || len > (kSiarrArtworkMaxKeys * 65LL + 128LL)) {
    return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  }
  NSString *content = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
  if (!content.length) return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  NSMutableArray<NSString *> *lines = [[content componentsSeparatedByString:@"\n"] mutableCopy];
  if (lines.count && lines.lastObject.length == 0) [lines removeLastObject];
  if (lines.count < 3) return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  if (![lines[0] isEqualToString:[profile scanKeyForPolicy:policy]]) {
    return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  }
  int64_t timestamp = [lines[1] longLongValue];
  int64_t age = siarrNowMs() - timestamp;
  if (timestamp <= 0 || age < 0 || age >= kSiarrArtworkDayMs) {
    return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  }
  NSInteger count = [lines[2] integerValue];
  if (count < 0 || count > kSiarrArtworkMaxKeys || (NSInteger)lines.count != count + 3) {
    return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  }
  NSRegularExpression *hexRe = siarrHex64Regex();
  NSMutableSet<NSString *> *keys = [NSMutableSet setWithCapacity:(NSUInteger)count];
  for (NSInteger i = 0; i < count; i++) {
    NSString *digest = lines[(NSUInteger)(i + 3)];
    if (digest.length != 64 || ![hexRe firstMatchInString:digest options:0 range:NSMakeRange(0, 64)]) {
      return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
    }
    [keys addObject:[NSString stringWithFormat:@"%@.%@", profile.scope, digest]];
  }
  if ((NSInteger)keys.count != count) return [[SiarrArtworkScan alloc] initWithCheckedAt:0 keys:[NSSet set]];
  return [[SiarrArtworkScan alloc] initWithCheckedAt:timestamp keys:keys];
}

- (SiarrArtworkScan *)saveScanForProfile:(SiarrArtworkProfile *)profile policy:(NSString *)policy keys:(NSArray<NSString *> *)keys {
  int64_t now = siarrNowMs();
  NSInteger cap = MIN((NSInteger)keys.count, kSiarrArtworkMaxKeys);
  NSMutableString *buf = [NSMutableString stringWithFormat:@"%@\n%lld\n%ld\n",
    [profile scanKeyForPolicy:policy], now, (long)cap];
  for (NSInteger i = 0; i < cap; i++) {
    NSString *key = keys[(NSUInteger)i];
    NSRange dot = [key rangeOfString:@"."];
    if (dot.location != NSNotFound) {
      [buf appendString:[key substringFromIndex:dot.location + 1]];
      [buf appendString:@"\n"];
    }
  }
  NSString *temp = [_directory stringByAppendingPathComponent:@"incoming"];
  NSString *target = [self manifestPathForScope:profile.scope];
  NSData *data = [buf dataUsingEncoding:NSUTF8StringEncoding];
  if (![data writeToFile:temp options:0 error:nil]
      || rename(temp.fileSystemRepresentation, target.fileSystemRepresentation) != 0) {
    [[NSFileManager defaultManager] removeItemAtPath:target error:nil];
  }
  [[NSFileManager defaultManager] removeItemAtPath:temp error:nil];
  return [[SiarrArtworkScan alloc] initWithCheckedAt:now keys:[NSSet setWithArray:keys]];
}

- (BOOL)clearScope:(NSString *)scope error:(NSError **)error {
  if (![self load:error]) return NO;
  NSFileManager *fm = [NSFileManager defaultManager];
  NSString *manifest = [self manifestPathForScope:scope];
  if ([fm fileExistsAtPath:manifest] && ![fm removeItemAtPath:manifest error:error]) return NO;
  NSString *prefix = [scope stringByAppendingString:@"."];
  NSArray<NSString *> *keys = [_entries.allKeys copy];
  for (NSString *key in keys) {
    if ([key hasPrefix:prefix]) {
      if (![self deleteEntry:_entries[key] forKey:key error:error]) return NO;
    }
  }
  return YES;
}

- (NSDictionary<NSString *, NSNumber *> *)statsForScope:(NSString *)scope error:(NSError **)error {
  if (![self load:error]) return nil;
  [self pruneMissing];
  NSString *prefix = [scope stringByAppendingString:@"."];
  int64_t bytes = 0, rollingBytes = 0;
  NSInteger images = 0, rollingImages = 0;
  for (NSString *key in _entries) {
    if (![key hasPrefix:prefix]) continue;
    SiarrArtworkEntry *entry = _entries[key];
    images++;
    bytes += entry.size;
    if (entry.rolling) {
      rollingImages++;
      rollingBytes += entry.size;
    }
  }
  int64_t remaining = MAX(0LL, _limit - _total);
  return @{
    @"used": @((double)_total),
    @"remaining": @((double)remaining),
    @"bytes": @((double)bytes),
    @"rollingBytes": @((double)rollingBytes),
    @"images": @(images),
    @"rollingImages": @(rollingImages),
    @"lowSpace": @(![self hasSpace])
  };
}

@end

#pragma mark - Active Session

@interface SiarrArtworkSession : NSObject
@property (nonatomic, strong, readonly) SiarrArtworkProfile *profile;
@property (nonatomic, copy, readonly) NSString *policy;
@property (nonatomic, strong) SiarrArtworkScan *scan;
@property (nonatomic, strong) NSSet<NSString *> *visibleKeys;
- (instancetype)initWithProfile:(SiarrArtworkProfile *)profile policy:(NSString *)policy scan:(SiarrArtworkScan *)scan;
- (BOOL)protectsKey:(NSString *)key;
@end

@implementation SiarrArtworkSession
- (instancetype)initWithProfile:(SiarrArtworkProfile *)profile policy:(NSString *)policy scan:(SiarrArtworkScan *)scan {
  if ((self = [super init])) {
    _profile = profile;
    _policy = [policy copy];
    _scan = scan;
    _visibleKeys = [NSSet set];
  }
  return self;
}
- (BOOL)protectsKey:(NSString *)key {
  return [_visibleKeys containsObject:key] || [_scan.keys containsObject:key];
}
@end

#pragma mark - Image Validation & Decoding

static SiarrArtworkImage *siarrValidatedImage(NSData *data, NSHTTPURLResponse *response) {
  if (![response isKindOfClass:[NSHTTPURLResponse class]] || response.statusCode != 200) return nil;
  NSString *cacheControl = [response valueForHTTPHeaderField:@"Cache-Control"].lowercaseString;
  if ([cacheControl containsString:@"no-store"]) return nil;
  if ([response valueForHTTPHeaderField:@"Content-Range"]) return nil;

  NSString *rawMime = [response valueForHTTPHeaderField:@"Content-Type"].lowercaseString;
  NSString *mime = [[rawMime componentsSeparatedByString:@";"].firstObject stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
  NSString *subtype = nil;
  if ([mime isEqualToString:@"image/webp"]) subtype = @"webp";
  else if ([mime isEqualToString:@"image/jpeg"]) subtype = @"jpeg";
  else if ([mime isEqualToString:@"image/png"]) subtype = @"png";
  if (!subtype) return nil;

  int64_t len = (int64_t)data.length;
  if (len < 12 || len > kSiarrArtworkMaxImage) return nil;
  if (response.expectedContentLength >= 0 && response.expectedContentLength != len) return nil;

  const uint8_t *bytes = (const uint8_t *)data.bytes;
  BOOL complete = NO;
  if ([subtype isEqualToString:@"jpeg"]) {
    complete = bytes[len - 2] == 0xff && bytes[len - 1] == 0xd9;
  } else if ([subtype isEqualToString:@"png"]) {
    complete = memcmp(bytes + len - 8, "IEND", 4) == 0;
  } else {
    uint32_t riffLen = (uint32_t)bytes[4] | ((uint32_t)bytes[5] << 8)
      | ((uint32_t)bytes[6] << 16) | ((uint32_t)bytes[7] << 24);
    complete = memcmp(bytes, "RIFF", 4) == 0 && memcmp(bytes + 8, "WEBP", 4) == 0 && (int64_t)riffLen == len - 8;
  }
  if (!complete) return nil;

  CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, nil);
  if (!src) return nil;
  NSDictionary *props = (__bridge_transfer NSDictionary *)CGImageSourceCopyPropertiesAtIndex(src, 0, nil);
  NSInteger w = [props[(__bridge NSString *)kCGImagePropertyPixelWidth] integerValue];
  NSInteger h = [props[(__bridge NSString *)kCGImagePropertyPixelHeight] integerValue];
  if (w < 1 || w > 8192 || h < 1 || h > 8192) {
    CFRelease(src);
    return nil;
  }
  NSDictionary *thumbOpts = @{
    (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
    (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @256,
    (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES
  };
  CGImageRef probe = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)thumbOpts);
  CFRelease(src);
  if (!probe) return nil;
  CGImageRelease(probe);
  return [[SiarrArtworkImage alloc] initWithData:data type:subtype];
}

static UIImage *siarrDecodeUIImage(NSData *data, CGSize size, CGFloat scale, CGFloat fallbackScale, RCTResizeMode resizeMode) {
  if (!data.length) return nil;
  CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, nil);
  if (!src) return [UIImage imageWithData:data];

  CGFloat s = scale > 0.0 ? scale : (fallbackScale > 0.0 ? fallbackScale : 2.0);
  NSDictionary *props = (__bridge_transfer NSDictionary *)CGImageSourceCopyPropertiesAtIndex(src, 0, nil);
  CGFloat pixelW = [props[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue];
  CGFloat pixelH = [props[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
  CGFloat maxSource = MAX(pixelW, pixelH);

  CGFloat targetMax = 0.0;
  if (size.width > 0.0 && size.height > 0.0 && pixelW > 0.0 && pixelH > 0.0) {
    CGFloat targetW = size.width * s;
    CGFloat targetH = size.height * s;
    CGFloat factor = (resizeMode == RCTResizeModeCover)
      ? MAX(targetW / pixelW, targetH / pixelH)
      : MIN(targetW / pixelW, targetH / pixelH);
    if (factor > 0.0 && factor < 1.0) {
      targetMax = ceil(maxSource * factor);
    }
  }

  CGImageRef cg = NULL;
  if (targetMax >= 16.0 && targetMax < maxSource) {
    NSDictionary *opts = @{
      (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
      (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
      (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(targetMax),
      (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES
    };
    cg = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts);
  }
  if (!cg) {
    NSDictionary *opts = @{
      (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
      (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
      (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(maxSource > 0 ? maxSource : 4096),
      (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES
    };
    cg = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts);
  }
  CFRelease(src);
  if (!cg) return [UIImage imageWithData:data];
  UIImage *img = [UIImage imageWithCGImage:cg scale:(scale > 0.0 ? scale : 1.0) orientation:UIImageOrientationUp];
  CGImageRelease(cg);
  return img;
}

#pragma mark - SiarrArtwork Bridge Module & RCTImageURLLoader

@interface SiarrArtwork : NSObject <RCTBridgeModule, RCTImageURLLoader, RCTInvalidating, NSURLSessionTaskDelegate>
@end

@implementation SiarrArtwork {
  SiarrArtworkStore *_store;
  dispatch_queue_t _queue;
  dispatch_queue_t _decodeQueue;
  dispatch_queue_t _pathQueue;
  nw_path_monitor_t _pathMonitor;
  NSURLSession *_session;
  NSCache<NSString *, UIImage *> *_decodedCache;
  id _memoryObserver;

  SiarrArtworkSession *_active;
  int64_t _revision;
  BOOL _paused;
  BOOL _metered;
  int64_t _epoch;
  int64_t _trickplayEpoch;
  NSMutableSet<NSURLSessionTask *> *_warming;
  NSMutableSet<NSURLSessionTask *> *_trickplayTasks;
  NSMutableDictionary<NSString *, NSURLSessionTask *> *_neighbours;
  CGFloat _screenScale;
}

RCT_EXPORT_MODULE(SiarrArtwork)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (instancetype)init {
  if ((self = [super init])) {
    NSString *caches = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject
      ?: NSTemporaryDirectory();
    _store = [[SiarrArtworkStore alloc] initWithDirectory:[caches stringByAppendingPathComponent:@"siarr-artwork-v1"]];
    dispatch_queue_attr_t serialAttr = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0);
    dispatch_queue_attr_t concAttr = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_CONCURRENT, QOS_CLASS_UTILITY, 0);
    _queue = dispatch_queue_create("com.siarr.artwork.store", serialAttr);
    _decodeQueue = dispatch_queue_create("com.siarr.artwork.decode", concAttr);
    _pathQueue = dispatch_queue_create("com.siarr.artwork.network", serialAttr);
    _warming = [NSMutableSet set];
    _trickplayTasks = [NSMutableSet set];
    _neighbours = [NSMutableDictionary dictionary];
    _metered = NO;
    _screenScale = 2.0;

    __weak typeof(self) weakScaleSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
      SiarrArtwork *strongSelf = weakScaleSelf;
      if (!strongSelf) return;
      CGFloat scale = 2.0;
      for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if ([scene isKindOfClass:[UIWindowScene class]]) {
          CGFloat s = ((UIWindowScene *)scene).screen.scale;
          if (s > 0.0) { scale = s; break; }
        }
      }
      @synchronized (strongSelf) { strongSelf->_screenScale = scale; }
    });

    _decodedCache = [[NSCache alloc] init];
    _decodedCache.totalCostLimit = 64 * 1024 * 1024;
    _decodedCache.countLimit = 240;

    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 20.0;
    cfg.timeoutIntervalForResource = 30.0;
    cfg.URLCache = nil;
    cfg.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    _session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];

    __weak typeof(self) weakSelf = self;
    _memoryObserver = [[NSNotificationCenter defaultCenter]
      addObserverForName:UIApplicationDidReceiveMemoryWarningNotification
                  object:nil
                   queue:nil
              usingBlock:^(__unused NSNotification *note) {
                [weakSelf clearMemoryCache];
              }];

    _pathMonitor = nw_path_monitor_create();
    nw_path_monitor_set_update_handler(_pathMonitor, ^(nw_path_t path) {
      SiarrArtwork *strongSelf = weakSelf;
      if (!strongSelf) return;
      BOOL satisfied = (nw_path_get_status(path) == nw_path_status_satisfied);
      BOOL expensive = nw_path_is_expensive(path);
      BOOL constrained = nw_path_is_constrained(path);
      @synchronized (strongSelf) {
        strongSelf->_metered = !satisfied || expensive || constrained;
      }
    });
    nw_path_monitor_set_queue(_pathMonitor, _pathQueue);
    nw_path_monitor_start(_pathMonitor);
  }
  return self;
}

- (void)clearMemoryCache {
  [_decodedCache removeAllObjects];
}

- (void)dealloc {
  if (_memoryObserver) [[NSNotificationCenter defaultCenter] removeObserver:_memoryObserver];
  if (_pathMonitor) nw_path_monitor_cancel(_pathMonitor);
  [_session invalidateAndCancel];
}

- (void)invalidate {
  @synchronized (self) {
    _active = nil;
    _revision++;
    _paused = NO;
    [self abortWarmLocked];
    [self abortTrickplayLocked];
    for (NSURLSessionTask *task in _neighbours.allValues) [task cancel];
    [_neighbours removeAllObjects];
  }
  [self clearMemoryCache];
  if (_pathMonitor) {
    nw_path_monitor_cancel(_pathMonitor);
    _pathMonitor = nil;
  }
  [_session invalidateAndCancel];
}

#pragma mark - NSURLSessionTaskDelegate

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request
 completionHandler:(void (^)(NSURLRequest * _Nullable))completionHandler {
  // Never follow redirects on artwork requests (matches Android OkHttp followRedirects(false)).
  completionHandler(nil);
}

#pragma mark - Internal Helpers

- (void)abortWarmLocked {
  _epoch++;
  for (NSURLSessionTask *task in _warming) [task cancel];
  [_warming removeAllObjects];
}

- (void)abortTrickplayLocked {
  _trickplayEpoch++;
  for (NSURLSessionTask *task in _trickplayTasks) [task cancel];
  [_trickplayTasks removeAllObjects];
}

- (BOOL)isValidSessionLocked:(SiarrArtworkSession *)session batch:(int64_t)batch {
  return _active == session && !_paused && batch == _epoch;
}

- (BOOL)isMetered {
  @synchronized (self) { return _metered; }
}

- (NSString *)memoryKeyForDiskKey:(NSString *)diskKey size:(CGSize)size scale:(CGFloat)scale resizeMode:(RCTResizeMode)mode {
  return [NSString stringWithFormat:@"%@|%dx%d@%.1f|%ld",
    diskKey, (int)llround(size.width), (int)llround(size.height), scale, (long)mode];
}

- (NSUInteger)costForImage:(UIImage *)img {
  if (!img.CGImage) return 1;
  return CGImageGetBytesPerRow(img.CGImage) * CGImageGetHeight(img.CGImage);
}

#pragma mark - RCTBridgeModule Methods

RCT_EXPORT_METHOD(configure:(NSString *)scope
                  server:(NSString *)baseUrl
                  megabytes:(double)megabytes
                  policy:(NSString *)policy
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  [self clearMemoryCache];
  int64_t version;
  @synchronized (self) {
    _active = nil;
    version = ++_revision;
    [self abortWarmLocked];
    [self abortTrickplayLocked];
  }
  dispatch_async(_queue, ^{
    NSError *err = nil;
    if (scope.length && baseUrl.length) {
      SiarrArtworkProfile *profile = [[SiarrArtworkProfile alloc] initWithScope:siarrSha256Hex(scope) baseUrl:baseUrl];
      if (!profile) {
        reject(@"E_ARTWORK", @"Invalid artwork cache configuration", nil);
        return;
      }
      double sizeMB = (isfinite(megabytes) && megabytes > 0) ? megabytes : 500.0;
      @synchronized (self) {
        if (version == self->_revision) {
          if (![self->_store resize:(int64_t)(sizeMB * 1024.0 * 1024.0) error:&err]) {
            reject(@"E_ARTWORK_STORAGE", @"Cannot update the artwork cache", err);
            return;
          }
          SiarrArtworkScan *scan = [self->_store scanForProfile:profile policy:policy];
          self->_active = [[SiarrArtworkSession alloc] initWithProfile:profile policy:policy scan:scan];
        }
      }
    }
    resolve([NSNull null]);
  });
}

RCT_EXPORT_METHOD(pause:(BOOL)paused) {
  @synchronized (self) {
    _paused = paused;
    if (paused) [self abortWarmLocked];
    else [_store startScan];
  }
}

RCT_EXPORT_METHOD(clear:(NSString *)scope
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  [self clearScope:scope remove:NO resolve:resolve reject:reject];
}

RCT_EXPORT_METHOD(remove:(NSString *)scope
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  [self clearScope:scope remove:YES resolve:resolve reject:reject];
}

- (void)clearScope:(NSString *)scope remove:(BOOL)remove resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  NSString *scopeHash = siarrSha256Hex(scope ?: @"");
  @synchronized (self) {
    if ([_active.profile.scope isEqualToString:scopeHash]) {
      [self abortWarmLocked];
      [self clearMemoryCache];
    }
  }
  dispatch_async(_queue, ^{
    NSError *err = nil;
    @synchronized (self) {
      SiarrArtworkSession *session = [self->_active.profile.scope isEqualToString:scopeHash] ? self->_active : nil;
      if (![self->_store clearScope:scopeHash error:&err]) {
        reject(@"E_ARTWORK_STORAGE", @"Cannot clear the artwork cache", err);
        return;
      }
      if (session) {
        if (remove) self->_active = nil;
        else {
          SiarrArtworkScan *fresh = [self->_store saveScanForProfile:session.profile policy:session.policy keys:@[]];
          self->_active = [[SiarrArtworkSession alloc] initWithProfile:session.profile policy:session.policy scan:fresh];
        }
      }
    }
    resolve([NSNull null]);
  });
}

RCT_EXPORT_METHOD(stats:(NSString *)scope
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  NSString *scopeHash = siarrSha256Hex(scope ?: @"");
  dispatch_async(_queue, ^{
    NSError *err = nil;
    NSDictionary<NSString *, NSNumber *> *raw = nil;
    int64_t checkedAt = 0;
    BOOL metered = NO;
    @synchronized (self) {
      raw = [self->_store statsForScope:scopeHash error:&err];
      if ([self->_active.profile.scope isEqualToString:scopeHash]) checkedAt = self->_active.scan.checkedAt;
      metered = self->_metered;
    }
    if (!raw) {
      reject(@"E_ARTWORK_STORAGE", @"Cannot read artwork cache stats", err);
      return;
    }
    resolve(@{
      @"checkedAt": @((double)checkedAt),
      @"used": raw[@"used"] ?: @0,
      @"remaining": raw[@"remaining"] ?: @0,
      @"bytes": raw[@"bytes"] ?: @0,
      @"rollingBytes": raw[@"rollingBytes"] ?: @0,
      @"images": raw[@"images"] ?: @0,
      @"rollingImages": raw[@"rollingImages"] ?: @0,
      @"metered": @(metered),
      @"lowSpace": raw[@"lowSpace"] ?: @NO
    });
  });
}

RCT_EXPORT_METHOD(protect:(NSString *)scope
                  urls:(NSArray *)urls
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  NSString *scopeHash = siarrSha256Hex(scope ?: @"");
  dispatch_async(_queue, ^{
    SiarrArtworkSession *session = nil;
    @synchronized (self) { session = self->_active; }
    if (!session || ![session.profile.scope isEqualToString:scopeHash]) {
      resolve([NSNull null]);
      return;
    }
    NSMutableSet<NSString *> *keys = [NSMutableSet set];
    for (id item in urls) {
      if (![item isKindOfClass:[NSString class]]) continue;
      NSURL *url = [NSURL URLWithString:(NSString *)item];
      NSString *key = [session.profile keyForURL:url warm:YES];
      if (key) [keys addObject:key];
    }
    @synchronized (self) {
      if (self->_active == session && ![keys isEqualToSet:session.visibleKeys]) {
        NSMutableSet<NSString *> *added = [keys mutableCopy];
        [added minusSet:session.visibleKeys];
        [self->_store promoteKeys:added];
        session.visibleKeys = keys;
      }
    }
    resolve([NSNull null]);
  });
}

RCT_EXPORT_METHOD(reconcile:(NSString *)scope
                  eligible:(NSArray *)eligible
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  NSString *scopeHash = siarrSha256Hex(scope ?: @"");
  dispatch_async(_queue, ^{
    SiarrArtworkSession *session = nil;
    @synchronized (self) { session = self->_active; }
    if (!session || ![session.profile.scope isEqualToString:scopeHash]) {
      resolve([NSNull null]);
      return;
    }
    NSMutableOrderedSet<NSString *> *ordered = [NSMutableOrderedSet orderedSet];
    for (id item in eligible) {
      if (![item isKindOfClass:[NSString class]]) continue;
      NSURL *url = [NSURL URLWithString:(NSString *)item];
      NSString *key = [session.profile keyForURL:url warm:YES];
      if (key) [ordered addObject:key];
    }
    NSArray<NSString *> *keys = ordered.array;
    @synchronized (self) {
      if (self->_active == session) {
        [self->_store reconcileScope:session.profile.scope eligible:keys];
        session.scan = [self->_store saveScanForProfile:session.profile policy:session.policy keys:keys];
      }
    }
    resolve([NSNull null]);
  });
}

- (void)warmStepCandidates:(NSArray<NSArray *> *)candidates
                     index:(NSUInteger)idx
                   session:(SiarrArtworkSession *)session
                     batch:(int64_t)batch
                   rolling:(BOOL)rolling
                     saved:(NSInteger)saved
                 requested:(NSInteger)requested
                   resolve:(RCTPromiseResolveBlock)resolve
                    reject:(RCTPromiseRejectBlock)reject {
  while (idx < candidates.count) {
    NSUInteger end = MIN(idx + 2, candidates.count);
    NSMutableArray<NSArray *> *missing = [NSMutableArray array];
    BOOL aborted = NO;
    BOOL isFull = NO;
    @synchronized (self) {
      if (![self isValidSessionLocked:session batch:batch]) {
        aborted = YES;
      } else {
        for (NSUInteger j = idx; j < end; j++) {
          NSArray *pair = candidates[j];
          if ([self->_store warmKey:pair[0] rolling:rolling image:nil error:nil]) {
            saved++;
          } else if (rolling && [self->_store scanFull]) {
            isFull = YES;
            break;
          } else {
            [missing addObject:pair];
          }
        }
        if (!isFull && rolling && [self->_store scanFull]) isFull = YES;
      }
    }
    if (aborted) {
      resolve(@{ @"saved": @(saved), @"requested": @(requested), @"full": @NO });
      return;
    }
    if (isFull) {
      resolve(@{ @"saved": @(saved), @"requested": @(requested), @"full": @YES });
      return;
    }
    if (!missing.count) {
      idx = end;
      continue;
    }
    BOOL space = NO;
    @synchronized (self) { space = [self->_store hasSpace]; }
    if (!space) {
      reject(@"E_ARTWORK_STORAGE", @"Insufficient space for artwork", nil);
      return;
    }

    NSInteger nextRequested = requested + (NSInteger)missing.count;
    __block NSInteger batchSaved = saved;
    __block BOOL writeFailed = NO;
    dispatch_group_t group = dispatch_group_create();
    for (NSArray *pair in missing) {
      NSString *key = pair[0];
      NSURL *url = pair[1];
      dispatch_group_enter(group);
      __block NSURLSessionDataTask *task = nil;
      task = [self->_session dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
        @synchronized (self) { if (task) [self->_warming removeObject:task]; }
        if (!err && data.length && [resp isKindOfClass:[NSHTTPURLResponse class]]) {
          SiarrArtworkImage *img = siarrValidatedImage(data, (NSHTTPURLResponse *)resp);
          if (img) {
            @synchronized (self) {
              if ([self isValidSessionLocked:session batch:batch] && !self->_metered) {
                NSError *putErr = nil;
                if ([self->_store warmKey:key rolling:rolling image:img error:&putErr]) {
                  batchSaved++;
                } else if (putErr) {
                  writeFailed = YES;
                }
              }
            }
          }
        }
        dispatch_group_leave(group);
      }];
      BOOL start = NO;
      @synchronized (self) {
        if ([self isValidSessionLocked:session batch:batch] && !self->_metered) {
          [self->_warming addObject:task];
          start = YES;
        }
      }
      if (start) [task resume];
      else dispatch_group_leave(group);
    }
    // Chain asynchronously via dispatch_group_notify instead of blocking _queue with dispatch_group_wait
    // (eliminates Thread Performance Checker priority inversion warnings).
    dispatch_group_notify(group, self->_queue, ^{
      if (writeFailed) {
        reject(@"E_ARTWORK_STORAGE", @"Artwork write failed", nil);
        return;
      }
      [self warmStepCandidates:candidates index:end session:session batch:batch rolling:rolling
                         saved:batchSaved requested:nextRequested resolve:resolve reject:reject];
    });
    return;
  }

  BOOL full = NO;
  @synchronized (self) { full = rolling && [self->_store scanFull]; }
  resolve(@{ @"saved": @(saved), @"requested": @(requested), @"full": @(full) });
}

RCT_EXPORT_METHOD(warm:(NSString *)scope
                  urls:(NSArray *)urls
                  rolling:(BOOL)rolling
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  NSString *scopeHash = siarrSha256Hex(scope ?: @"");
  int64_t batch;
  SiarrArtworkSession *session;
  BOOL paused;
  @synchronized (self) {
    batch = _epoch;
    session = _active;
    paused = _paused;
  }
  if (paused || !session || ![session.profile.scope isEqualToString:scopeHash]) {
    resolve(@{ @"saved": @0, @"requested": @0, @"full": @NO });
    return;
  }
  dispatch_async(_queue, ^{
    NSMutableSet<NSString *> *seen = [NSMutableSet set];
    NSMutableArray<NSArray *> *candidates = [NSMutableArray array];
    for (id item in urls) {
      if (![item isKindOfClass:[NSString class]]) continue;
      NSURL *url = [NSURL URLWithString:(NSString *)item];
      NSString *key = [session.profile keyForURL:url warm:YES];
      if (key && ![seen containsObject:key]) {
        [seen addObject:key];
        [candidates addObject:@[key, url]];
      }
    }
    if ([self isMetered]) {
      resolve(@{ @"saved": @0, @"requested": @0, @"full": @NO });
      return;
    }
    [self warmStepCandidates:candidates index:0 session:session batch:batch rolling:rolling
                       saved:0 requested:0 resolve:resolve reject:reject];
  });
}

- (void)trickplayStepURLs:(NSArray<NSURL *> *)urls
                    index:(NSUInteger)index
                  headers:(NSDictionary<NSString *, NSString *> *)headers
                  session:(SiarrArtworkSession *)session
                    batch:(int64_t)batch {
  if (index >= urls.count) return;
  NSUInteger end = MIN(index + 2, urls.count);
  NSMutableArray<NSURLRequest *> *pending = [NSMutableArray array];
  NSURLCache *urlCache = NSURLCache.sharedURLCache;
  for (NSUInteger i = index; i < end; i++) {
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:urls[i]];
    req.HTTPMethod = @"GET";
    for (NSString *k in headers) [req setValue:headers[k] forHTTPHeaderField:k];
    if ([urlCache cachedResponseForRequest:req] == nil) [pending addObject:req];
  }
  if (!pending.count) {
    [self trickplayStepURLs:urls index:end headers:headers session:session batch:batch];
    return;
  }
  dispatch_group_t group = dispatch_group_create();
  for (NSURLRequest *req in pending) {
    dispatch_group_enter(group);
    __block NSURLSessionDataTask *task = nil;
    task = [self->_session dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
      @synchronized (self) { if (task) [self->_trickplayTasks removeObject:task]; }
      if (!err && data.length && [resp isKindOfClass:[NSHTTPURLResponse class]]) {
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)resp;
        SiarrArtworkImage *img = siarrValidatedImage(data, http);
        if (img && http.URL) {
          NSMutableDictionary<NSString *, NSString *> *hdrs = [NSMutableDictionary dictionary];
          for (id k in http.allHeaderFields) {
            if ([k isKindOfClass:[NSString class]] && [http.allHeaderFields[k] isKindOfClass:[NSString class]]) {
              hdrs[(NSString *)k] = (NSString *)http.allHeaderFields[k];
            }
          }
          hdrs[@"Cache-Control"] = @"public, max-age=31536000, immutable";
          NSHTTPURLResponse *cachedHttp = [[NSHTTPURLResponse alloc] initWithURL:http.URL
                                                                      statusCode:200
                                                                     HTTPVersion:@"HTTP/1.1"
                                                                    headerFields:hdrs];
          if (cachedHttp) {
            NSCachedURLResponse *cachedResp = [[NSCachedURLResponse alloc] initWithResponse:cachedHttp
                                                                                       data:data
                                                                                   userInfo:nil
                                                                              storagePolicy:NSURLCacheStorageAllowed];
            [NSURLCache.sharedURLCache storeCachedResponse:cachedResp forRequest:req];
          }
        }
      }
      dispatch_group_leave(group);
    }];
    task.priority = NSURLSessionTaskPriorityLow;
    BOOL started = NO;
    @synchronized (self) {
      if (self->_active == session && self->_trickplayEpoch == batch) {
        [self->_trickplayTasks addObject:task];
        started = YES;
      }
    }
    if (started) [task resume];
    else dispatch_group_leave(group);
  }
  dispatch_group_notify(group, self->_queue, ^{
    BOOL valid = NO;
    @synchronized (self) { valid = (self->_active == session && self->_trickplayEpoch == batch); }
    if (valid) [self trickplayStepURLs:urls index:end headers:headers session:session batch:batch];
  });
}

RCT_EXPORT_METHOD(prefetchTrickplay:(NSArray *)urls headers:(nullable NSDictionary *)headers) {
  SiarrArtworkSession *session = nil;
  int64_t batch = 0;
  @synchronized (self) {
    [self abortTrickplayLocked];
    session = _active;
    batch = _trickplayEpoch;
  }
  if (!session || !urls.count) return;
  NSMutableDictionary<NSString *, NSString *> *cleanHeaders = [NSMutableDictionary dictionary];
  if ([headers isKindOfClass:[NSDictionary class]]) {
    for (id k in headers) {
      id v = headers[k];
      if ([k isKindOfClass:[NSString class]] && [v isKindOfClass:[NSString class]]) {
        cleanHeaders[(NSString *)k] = (NSString *)v;
      }
    }
  }
  NSUInteger cap = MIN(urls.count, (NSUInteger)256);
  NSMutableArray<NSURL *> *valid = [NSMutableArray array];
  NSMutableSet<NSString *> *seen = [NSMutableSet set];
  for (NSUInteger i = 0; i < cap; i++) {
    id raw = urls[i];
    if (![raw isKindOfClass:[NSString class]]) continue;
    NSURL *url = [NSURL URLWithString:(NSString *)raw];
    if (url && [session.profile isTrickplayURL:url] && ![seen containsObject:url.absoluteString]) {
      [seen addObject:url.absoluteString];
      [valid addObject:url];
    }
  }
  if (!valid.count) return;
  dispatch_async(_queue, ^{
    BOOL ok = NO;
    @synchronized (self) { ok = (self->_active == session && self->_trickplayEpoch == batch); }
    if (ok) [self trickplayStepURLs:valid index:0 headers:cleanHeaders session:session batch:batch];
  });
}

RCT_EXPORT_METHOD(thumbnails:(NSArray *)urls) {
  NSMutableSet<NSString *> *wanted = [NSMutableSet set];
  NSUInteger limit = MIN(urls.count, (NSUInteger)4);
  for (NSUInteger i = 0; i < limit; i++) {
    id item = urls[i];
    if ([item isKindOfClass:[NSString class]]) [wanted addObject:(NSString *)item];
  }
  SiarrArtworkSession *session = nil;
  NSMutableArray<NSString *> *toFetch = [NSMutableArray array];
  @synchronized (self) {
    session = _active;
    NSArray<NSString *> *existing = [_neighbours.allKeys copy];
    for (NSString *uri in existing) {
      if (![wanted containsObject:uri]) {
        [_neighbours[uri] cancel];
        [_neighbours removeObjectForKey:uri];
      }
    }
    if (!session) return;
    for (NSString *uri in wanted) {
      if (!_neighbours[uri]) [toFetch addObject:uri];
    }
  }
  for (NSString *uri in toFetch) {
    NSURL *url = [NSURL URLWithString:uri];
    NSString *key = [session.profile keyForURL:url warm:NO];
    if (!url || !key) continue;
    dispatch_async(_decodeQueue, ^{
      SiarrArtworkImage *hit = nil;
      @synchronized (self) {
        if (self->_active == session) hit = [self->_store readKey:key rolling:[session protectsKey:key]];
      }
      if (hit) return;
      __block NSURLSessionDataTask *task = nil;
      task = [self->_session dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
        @synchronized (self) {
          if (self->_neighbours[uri] == task) [self->_neighbours removeObjectForKey:uri];
        }
        if (err || !data.length || ![resp isKindOfClass:[NSHTTPURLResponse class]]) return;
        SiarrArtworkImage *img = siarrValidatedImage(data, (NSHTTPURLResponse *)resp);
        if (!img) return;
        @synchronized (self) {
          if (self->_active == session) [self->_store putKey:key image:img rolling:[session protectsKey:key] error:nil];
        }
      }];
      task.priority = NSURLSessionTaskPriorityLow;
      BOOL started = NO;
      @synchronized (self) {
        if (self->_active == session && !self->_neighbours[uri]) {
          self->_neighbours[uri] = task;
          started = YES;
        }
      }
      if (started) [task resume];
    });
  }
}

#pragma mark - RCTImageURLLoader

- (float)loaderPriority { return 100.0f; }

- (BOOL)requiresScheduling { return YES; }

- (BOOL)shouldCacheLoadedImages { return NO; }

- (BOOL)canLoadImageURL:(NSURL *)requestURL {
  if (!requestURL) return NO;
  @synchronized (self) {
    return _active != nil && [_active.profile keyForURL:requestURL warm:NO] != nil;
  }
}

- (nullable RCTImageLoaderCancellationBlock)loadImageForURL:(NSURL *)imageURL
                                                       size:(CGSize)size
                                                      scale:(CGFloat)scale
                                                 resizeMode:(RCTResizeMode)resizeMode
                                            progressHandler:(RCTImageLoaderProgressBlock)progressHandler
                                         partialLoadHandler:(RCTImageLoaderPartialLoadBlock)partialLoadHandler
                                          completionHandler:(RCTImageLoaderCompletionBlock)completionHandler {
  return [self loadImageForURL:imageURL size:size scale:scale resizeMode:resizeMode
               progressHandler:progressHandler partialLoadHandler:partialLoadHandler
 completionHandlerWithMetadata:^(NSError *error, UIImage *image, __unused id metadata) {
   completionHandler(error, image);
 }];
}

- (nullable RCTImageLoaderCancellationBlock)loadImageForURL:(NSURL *)imageURL
                                                       size:(CGSize)size
                                                      scale:(CGFloat)scale
                                                 resizeMode:(RCTResizeMode)resizeMode
                                            progressHandler:(RCTImageLoaderProgressBlock)progressHandler
                                         partialLoadHandler:(RCTImageLoaderPartialLoadBlock)partialLoadHandler
                              completionHandlerWithMetadata:(RCTImageLoaderCompletionBlockWithMetadata)completionHandlerWithMetadata {
  SiarrArtworkSession *session = nil;
  NSString *key = nil;
  CGFloat fallbackScale = 2.0;
  @synchronized (self) {
    session = _active;
    key = [session.profile keyForURL:imageURL warm:NO];
    fallbackScale = _screenScale;
  }
  if (!session || !key) {
    NSError *err = [NSError errorWithDomain:kSiarrArtworkErrorDomain code:4 userInfo:@{ NSLocalizedDescriptionKey: @"Artwork session inactive" }];
    completionHandlerWithMetadata(err, nil, nil);
    return ^{};
  }

  NSString *memKey = [self memoryKeyForDiskKey:key size:size scale:scale resizeMode:resizeMode];
  UIImage *memHit = [_decodedCache objectForKey:memKey];
  if (memHit) {
    completionHandlerWithMetadata(nil, memHit, nil);
    return ^{};
  }

  __block BOOL cancelled = NO;
  __block NSURLSessionDataTask *activeTask = nil;

  dispatch_async(_decodeQueue, ^{
    if (cancelled) return;
    SiarrArtworkImage *diskHit = nil;
    @synchronized (self) {
      if (self->_active == session) {
        diskHit = [self->_store readKey:key rolling:[session protectsKey:key]];
      }
    }
    if (diskHit) {
      UIImage *img = siarrDecodeUIImage(diskHit.data, size, scale, fallbackScale, resizeMode);
      if (cancelled) return;
      if (img) {
        @synchronized (self) {
          if (self->_active == session) {
            [self->_decodedCache setObject:img forKey:memKey cost:[self costForImage:img]];
          }
        }
        completionHandlerWithMetadata(nil, img, nil);
        return;
      }
    }

    NSURLSessionDataTask *task = [self->_session dataTaskWithURL:imageURL completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
      if (cancelled) return;
      if (err || !data.length) {
        completionHandlerWithMetadata(err ?: [NSError errorWithDomain:kSiarrArtworkErrorDomain code:5 userInfo:@{ NSLocalizedDescriptionKey: @"Empty artwork response" }], nil, nil);
        return;
      }
      if ([resp isKindOfClass:[NSHTTPURLResponse class]]) {
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)resp;
        if (http.statusCode < 200 || http.statusCode >= 300) {
          NSError *httpErr = [NSError errorWithDomain:kSiarrArtworkErrorDomain code:http.statusCode userInfo:@{ NSLocalizedDescriptionKey: [NSString stringWithFormat:@"HTTP %ld", (long)http.statusCode] }];
          completionHandlerWithMetadata(httpErr, nil, nil);
          return;
        }
        SiarrArtworkImage *validated = siarrValidatedImage(data, http);
        if (validated) {
          @synchronized (self) {
            if (self->_active == session) {
              [self->_store putKey:key image:validated rolling:[session protectsKey:key] error:nil];
            }
          }
        }
      }
      UIImage *img = siarrDecodeUIImage(data, size, scale, fallbackScale, resizeMode);
      if (cancelled) return;
      if (!img) {
        completionHandlerWithMetadata([NSError errorWithDomain:kSiarrArtworkErrorDomain code:6 userInfo:@{ NSLocalizedDescriptionKey: @"Cannot decode artwork" }], nil, nil);
        return;
      }
      @synchronized (self) {
        if (self->_active == session) {
          [self->_decodedCache setObject:img forKey:memKey cost:[self costForImage:img]];
        }
      }
      completionHandlerWithMetadata(nil, img, nil);
    }];
    @synchronized (self) {
      if (cancelled) { [task cancel]; return; }
      activeTask = task;
    }
    [task resume];
  });

  return ^{
    @synchronized (self) {
      cancelled = YES;
      [activeTask cancel];
      activeTask = nil;
    }
  };
}

@end
