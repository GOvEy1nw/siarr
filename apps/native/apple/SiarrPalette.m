#import <UIKit/UIKit.h>
#import <React/RCTBridgeModule.h>

@interface SiarrPalette : NSObject <RCTBridgeModule, NSURLSessionTaskDelegate>
@end

@implementation SiarrPalette {
  NSURLSession *_session;
  NSCache<NSString *, NSString *> *_tintCache;
  NSURLSessionDataTask *_logoTask;
  NSURLSessionDataTask *_sceneTask;
}

RCT_EXPORT_MODULE(SiarrPalette)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (instancetype)init {
  if ((self = [super init])) {
    // Purge any legacy on-disk NSURLCache directory so server/IPTV logo URLs
    // are never persisted in plaintext SQLite Cache.db.
    NSURL *legacyDir = [[NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject
      URLByAppendingPathComponent:@"siarr-palette" isDirectory:YES];
    if (legacyDir) {
      [NSFileManager.defaultManager removeItemAtURL:legacyDir error:nil];
    }
    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 8.0;
    cfg.URLCache = nil;
    cfg.HTTPCookieStorage = nil;
    cfg.HTTPShouldSetCookies = NO;
    cfg.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
    cfg.URLCredentialStorage = nil;
    _session = [NSURLSession sessionWithConfiguration:cfg delegate:self delegateQueue:nil];
    _tintCache = [[NSCache alloc] init];
    _tintCache.countLimit = 256;
  }
  return self;
}

- (void)invalidate {
  @synchronized (self) {
    [_logoTask cancel]; _logoTask = nil;
    [_sceneTask cancel]; _sceneTask = nil;
  }
  [_tintCache removeAllObjects];
  [_session invalidateAndCancel];
}

// Block cross-host or scheme-downgrade redirects when sampling artwork/logos.
- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                    newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest * _Nullable))completionHandler {
  completionHandler(nil);
}

static NSURL *httpUrl(NSString *uri) {
  if (!uri.length) return nil;
  NSURL *url = [NSURL URLWithString:uri];
  NSString *scheme = url.scheme.lowercaseString;
  if (![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"https"]) return nil;
  return url;
}

static uint8_t *renderRGBA(UIImage *image, size_t size) {
  CGImageRef cg = image.CGImage;
  if (!cg) return NULL;
  uint8_t *buf = calloc(size * size * 4, 1);
  if (!buf) return NULL;
  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(buf, size, size, 8, size * 4, cs,
    (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
  CGColorSpaceRelease(cs);
  if (!ctx) {
    free(buf);
    return NULL;
  }
  CGContextSetInterpolationQuality(ctx, kCGInterpolationMedium);
  CGContextDrawImage(ctx, CGRectMake(0, 0, size, size), cg);
  CGContextRelease(ctx);
  return buf;
}

static void rgbToHsv(uint8_t r8, uint8_t g8, uint8_t b8, float *sOut, float *vOut) {
  float r = r8 / 255.0f, g = g8 / 255.0f, b = b8 / 255.0f;
  float mx = MAX(r, MAX(g, b));
  float mn = MIN(r, MIN(g, b));
  *vOut = mx;
  *sOut = mx > 0.0f ? (mx - mn) / mx : 0.0f;
}

- (void)samplePixels:(NSString *)uri
             isScene:(BOOL)isScene
             resolve:(RCTPromiseResolveBlock)resolve {
  NSURL *url = httpUrl(uri);
  if (!url) { resolve(nil); return; }
  NSURLSessionDataTask *task = [_session dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
    NSHTTPURLResponse *http = [resp isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)resp : nil;
    if (err || !data.length || data.length > 8 * 1024 * 1024 || (http && (http.statusCode < 200 || http.statusCode >= 300))) {
      resolve(nil);
      return;
    }
    UIImage *img = [UIImage imageWithData:data];
    if (!img) { resolve(nil); return; }
    const size_t dim = 12;
    uint8_t *px = renderRGBA(img, dim);
    if (!px) { resolve(nil); return; }
    NSMutableArray<NSNumber *> *out = [NSMutableArray arrayWithCapacity:dim * dim];
    for (size_t i = 0; i < dim * dim * 4; i += 4) {
      uint8_t a = px[i + 3];
      if (a < 96) continue;
      // Unpremultiply safely
      uint8_t r = (uint8_t)MIN(255, (int)px[i] * 255 / a);
      uint8_t g = (uint8_t)MIN(255, (int)px[i + 1] * 255 / a);
      uint8_t b = (uint8_t)MIN(255, (int)px[i + 2] * 255 / a);
      [out addObject:@(((int)r << 16) | ((int)g << 8) | (int)b)];
    }
    free(px);
    resolve(out);
  }];
  @synchronized (self) {
    if (isScene) { [_sceneTask cancel]; _sceneTask = task; }
    else { [_logoTask cancel]; _logoTask = task; }
  }
  [task resume];
}

RCT_EXPORT_METHOD(cancelLogoPixels) {
  @synchronized (self) { [_logoTask cancel]; _logoTask = nil; }
}

RCT_EXPORT_METHOD(cancelScenePixels) {
  @synchronized (self) { [_sceneTask cancel]; _sceneTask = nil; }
}

RCT_EXPORT_METHOD(clearCache) {
  [_tintCache removeAllObjects];
}

RCT_EXPORT_METHOD(logoPixels:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [self samplePixels:uri isScene:NO resolve:resolve];
}

RCT_EXPORT_METHOD(scenePixels:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [self samplePixels:uri isScene:YES resolve:resolve];
}

RCT_EXPORT_METHOD(logoTint:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSURL *url = httpUrl(uri);
  if (!url) { resolve(nil); return; }
  NSString *cached = [_tintCache objectForKey:uri];
  if (cached) {
    resolve(cached.length ? cached : nil);
    return;
  }
  NSURLSessionDataTask *task = [_session dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
    NSHTTPURLResponse *http = [resp isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)resp : nil;
    if (err || !data.length || data.length > 8 * 1024 * 1024 || (http && (http.statusCode < 200 || http.statusCode >= 300))) {
      [self->_tintCache setObject:@"" forKey:uri];
      resolve(nil);
      return;
    }
    UIImage *img = [UIImage imageWithData:data];
    if (!img) {
      [self->_tintCache setObject:@"" forKey:uri];
      resolve(nil);
      return;
    }
    const size_t dim = 16;
    uint8_t *px = renderRGBA(img, dim);
    if (!px) {
      [self->_tintCache setObject:@"" forKey:uri];
      resolve(nil);
      return;
    }
    int bestColor = 0;
    float bestScore = -1.0f;
    for (size_t i = 0; i < dim * dim * 4; i += 4) {
      uint8_t a = px[i + 3];
      if (a < 128) continue;
      uint8_t r = (uint8_t)MIN(255, (int)px[i] * 255 / a);
      uint8_t g = (uint8_t)MIN(255, (int)px[i + 1] * 255 / a);
      uint8_t b = (uint8_t)MIN(255, (int)px[i + 2] * 255 / a);
      float s = 0, v = 0;
      rgbToHsv(r, g, b, &s, &v);
      if (s < 0.18f || v < 0.12f || (v > 0.94f && s < 0.25f)) continue;
      float score = s * (1.0f - fabsf(v - 0.55f));
      if (score > bestScore) {
        bestScore = score;
        bestColor = ((int)r << 16) | ((int)g << 8) | (int)b;
      }
    }
    free(px);
    NSString *hex = bestScore >= 0.0f ? [NSString stringWithFormat:@"#%06x", bestColor] : @"";
    [self->_tintCache setObject:hex forKey:uri];
    resolve(hex.length ? hex : nil);
  }];
  [task resume];
}

@end
