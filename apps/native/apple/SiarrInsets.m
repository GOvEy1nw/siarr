#import <UIKit/UIKit.h>
#import <React/RCTEventEmitter.h>

@interface SiarrInsets : RCTEventEmitter
@end

@implementation SiarrInsets {
  BOOL _hasListeners;
  UIEdgeInsets _last;
  BOOL _hasLast;
}

RCT_EXPORT_MODULE(SiarrInsets)

+ (BOOL)requiresMainQueueSetup { return YES; }

- (NSArray<NSString *> *)supportedEvents {
  return @[@"SiarrSafeAreaInsets"];
}

static UIEdgeInsets currentSafeAreaInsets(void) {
  UIEdgeInsets insets = UIEdgeInsetsZero;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    UIWindowScene *windowScene = (UIWindowScene *)scene;
    for (UIWindow *window in windowScene.windows) {
      if (window.isKeyWindow) return window.safeAreaInsets;
      insets = window.safeAreaInsets;
    }
  }
  return insets;
}

static NSDictionary *insetsDictionary(UIEdgeInsets i) {
  return @{
    @"top": @(i.top),
    @"bottom": @(i.bottom),
    @"left": @(i.left),
    @"right": @(i.right)
  };
}

- (NSDictionary *)constantsToExport {
  if (![NSThread isMainThread]) return insetsDictionary(UIEdgeInsetsZero);
  return insetsDictionary(currentSafeAreaInsets());
}

- (void)startObserving {
  _hasListeners = YES;
  NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
  [nc addObserver:self selector:@selector(emitInsets) name:@"SiarrSafeAreaInsetsDidChange" object:nil];
  [nc addObserver:self selector:@selector(emitInsets) name:UIApplicationDidBecomeActiveNotification object:nil];
  [nc addObserver:self selector:@selector(emitInsets) name:UIDeviceOrientationDidChangeNotification object:nil];
  dispatch_async(dispatch_get_main_queue(), ^{ [self emitInsets]; });
}

- (void)stopObserving {
  _hasListeners = NO;
  [NSNotificationCenter.defaultCenter removeObserver:self];
}

- (void)emitInsets {
  if (!_hasListeners) return;
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self->_hasListeners) return;
    UIEdgeInsets next = currentSafeAreaInsets();
    if (self->_hasLast && UIEdgeInsetsEqualToEdgeInsets(self->_last, next)) return;
    self->_last = next;
    self->_hasLast = YES;
    [self sendEventWithName:@"SiarrSafeAreaInsets" body:insetsDictionary(next)];
  });
}

RCT_EXPORT_METHOD(getInsets:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_main_queue(), ^{
    resolve(insetsDictionary(currentSafeAreaInsets()));
  });
}

@end
