#import <AVFoundation/AVFoundation.h>
#import <CoreMedia/CoreMedia.h>
#import <UIKit/UIKit.h>
#import <VideoToolbox/VideoToolbox.h>
#import <objc/runtime.h>
#import <React/RCTBridgeModule.h>
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wnullability-completeness"
#import <React/RCTHTTPRequestHandler.h>
#pragma clang diagnostic pop

@interface SiarrTransportGuard : NSObject
@end

@interface SiarrCodecs : NSObject <RCTBridgeModule>
@end

static void (*gOrigWillRedirect)(id, SEL, NSURLSession *, NSURLSessionTask *, NSHTTPURLResponse *, NSURLRequest *, void (^)(NSURLRequest *));

static void siarrWillPerformHTTPRedirection(id self,
                                            SEL _cmd,
                                            NSURLSession *session,
                                            NSURLSessionTask *task,
                                            NSHTTPURLResponse *response,
                                            NSURLRequest *newRequest,
                                            void (^completionHandler)(NSURLRequest *)) {
  // React Native's fetch polyfill ignores redirect: 'error'. Match Android's OkHttp
  // interceptor by refusing to follow 30x redirects on Jellyfin / Siarr Manager SDK
  // calls so tokens and Manager endpoints cannot be redirected or spoofed.
  NSString *auth = [task.originalRequest valueForHTTPHeaderField:@"Authorization"];
  NSString *xEmby = [task.originalRequest valueForHTTPHeaderField:@"X-Emby-Authorization"];
  if ([auth hasPrefix:@"MediaBrowser "] || [xEmby hasPrefix:@"MediaBrowser "]) {
    completionHandler(nil);
    return;
  }
  if (gOrigWillRedirect) {
    gOrigWillRedirect(self, _cmd, session, task, response, newRequest, completionHandler);
  } else {
    completionHandler(nil);
  }
}

@implementation SiarrTransportGuard

+ (void)load {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    // Disable shared cookie jar, credential storage, and on-disk URL cache for JS fetch/axios.
    RCTSetCustomNSURLSessionConfigurationProvider(^NSURLSessionConfiguration *{
      NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
      cfg.HTTPShouldSetCookies = NO;
      cfg.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
      cfg.HTTPCookieStorage = nil;
      cfg.URLCredentialStorage = nil;
      cfg.URLCache = nil;
      return cfg;
    });

    Class cls = [RCTHTTPRequestHandler class];
    SEL sel = @selector(URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:);
    Method method = class_getInstanceMethod(cls, sel);
    if (method) {
      gOrigWillRedirect = (void (*)(id, SEL, NSURLSession *, NSURLSessionTask *, NSHTTPURLResponse *, NSURLRequest *, void (^)(NSURLRequest *)))
        method_setImplementation(method, (IMP)siarrWillPerformHTTPRedirection);
    }
  });
}

@end

@implementation SiarrCodecs

RCT_EXPORT_MODULE(SiarrCodecs)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSDictionary *)constantsToExport {
  NSBundle *bundle = [NSBundle mainBundle];
  NSString *versionName = [bundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"0.1.0";
  NSString *versionCode = [bundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"1";
  NSString *bundleId = [bundle bundleIdentifier] ?: @"com.siarr.ios";
  return @{
    @"versionName": versionName,
    @"versionCode": versionCode,
    @"applicationId": bundleId,
  };
}

static BOOL hardwareSupportsAv1(void) {
  // 'av01' FourCC (kCMVideoCodecType_AV1 on iOS 17+ SDKs)
  CMVideoCodecType av1 = (CMVideoCodecType)0x61763031;
  return VTIsHardwareDecodeSupported(av1);
}

static dispatch_queue_t audioSessionQueue(void) {
  static dispatch_queue_t queue;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    queue = dispatch_queue_create("com.siarr.audio-session", DISPATCH_QUEUE_SERIAL);
  });
  return queue;
}

RCT_EXPORT_METHOD(configureAudioSession:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(audioSessionQueue(), ^{
    AVAudioSession *session = [AVAudioSession sharedInstance];
    NSError *error = nil;
#if TARGET_OS_TV
    AVAudioSessionRouteSharingPolicy desiredPolicy = AVAudioSessionRouteSharingPolicyLongFormAudio;
#else
    AVAudioSessionRouteSharingPolicy desiredPolicy = AVAudioSessionRouteSharingPolicyLongFormVideo;
#endif
    BOOL needsCategory = ![session.category isEqualToString:AVAudioSessionCategoryPlayback]
      || ![session.mode isEqualToString:AVAudioSessionModeMoviePlayback]
      || session.routeSharingPolicy != desiredPolicy;
    if (needsCategory) {
      [session setCategory:AVAudioSessionCategoryPlayback
                      mode:AVAudioSessionModeMoviePlayback
        routeSharingPolicy:desiredPolicy
                   options:0
                     error:&error];
    }
    if (!error) {
      [session setActive:YES error:&error];
    }
    resolve(@(error == nil));
  });
}

RCT_EXPORT_METHOD(supports:(NSString *)codec
                  width:(double)width
                  height:(double)height
                  fps:(double)fps
                  bitDepth:(double)bitDepth
                  hdr:(NSString * _Nullable)hdr
                  dvLevel:(double)dvLevel
                  overrideDisplay:(BOOL)overrideDisplay
                  requireDvConverter:(BOOL)requireDvConverter
                  hardwareOnly:(BOOL)hardwareOnly
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  NSString *norm = codec.lowercaseString;
  if (!norm.length || width <= 0 || height <= 0 || width > 4096 || height > 2160 || fps <= 0 || fps > 65) {
    resolve(@NO);
    return;
  }
  if (requireDvConverter) {
    resolve(@NO);
    return;
  }

  BOOL codecOk = NO;
  if ([norm isEqualToString:@"h264"]) {
    codecOk = (bitDepth <= 8);
  } else if ([norm isEqualToString:@"hevc"] || [norm isEqualToString:@"h265"]) {
    codecOk = (bitDepth == 8 || bitDepth == 10) && VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC);
  } else if ([norm isEqualToString:@"av1"]) {
    codecOk = (bitDepth == 8 || bitDepth == 10) && hardwareSupportsAv1();
  }

  if (!codecOk) {
    resolve(@NO);
    return;
  }

  if (!hdr.length) {
    resolve(@YES);
    return;
  }

  // AVFoundation natively decodes HDR10, HLG, and single-layer Dolby Vision (Profiles 5, 8, 10)
  // and performs hardware tone-mapping on SDR Apple screens. Dual-layer DV Profile 7 is unsupported.
  if ([hdr isEqualToString:@"HDR10"] || [hdr isEqualToString:@"HDR10+"] || [hdr isEqualToString:@"HLG"]) {
    resolve([norm isEqualToString:@"hevc"] || [norm isEqualToString:@"h265"] || [norm isEqualToString:@"av1"] ? hdr : @NO);
    return;
  }
  if ([hdr isEqualToString:@"DV5"] || [hdr isEqualToString:@"DV8"]) {
    resolve(([norm isEqualToString:@"hevc"] || [norm isEqualToString:@"h265"]) ? hdr : @NO);
    return;
  }
  if ([hdr isEqualToString:@"DV10"]) {
    resolve([norm isEqualToString:@"av1"] ? hdr : @NO);
    return;
  }

  resolve(@NO);
}

@end
