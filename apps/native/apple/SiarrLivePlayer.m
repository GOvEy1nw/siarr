#import <React/RCTConvert.h>
#import <React/RCTViewManager.h>
#import "Siarr-Swift.h"

@interface SiarrLivePlayerInteropRegistrar : NSObject
@end

@implementation SiarrLivePlayerInteropRegistrar

+ (void)load {
  Class interop = NSClassFromString(@"RCTLegacyViewManagerInteropComponentView");
  SEL sel = NSSelectorFromString(@"supportLegacyViewManagerWithName:");
  if (interop && [interop respondsToSelector:sel]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    [interop performSelector:sel withObject:@"SiarrLivePlayer"];
#pragma clang diagnostic pop
  }
}

@end

@interface SiarrLivePlayerManager : RCTViewManager
@end

@implementation SiarrLivePlayerManager

RCT_EXPORT_MODULE(SiarrLivePlayer)

- (UIView *)view {
  return [[SiarrLivePlayerView alloc] initWithFrame:CGRectZero];
}

RCT_EXPORT_VIEW_PROPERTY(uri, NSString)
RCT_EXPORT_VIEW_PROPERTY(headers, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(resizeMode, NSString)
RCT_EXPORT_VIEW_PROPERTY(bufferDuration, NSNumber)
RCT_EXPORT_VIEW_PROPERTY(audioIndex, NSNumber)
RCT_EXPORT_VIEW_PROPERTY(captionIndex, NSNumber)
RCT_EXPORT_VIEW_PROPERTY(paused, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onLiveBuffer, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onLiveLoad, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onLiveReady, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onLiveError, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onLiveEnd, RCTDirectEventBlock)

@end
