#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>
#import <React/RCTConvert.h>
#import <React/RCTViewManager.h>

@interface SiarrIconView : UIImageView
@property (nonatomic, copy, nullable) NSString *iconName;
@property (nonatomic, strong, nullable) UIColor *iconTint;
@end

@implementation SiarrIconView {
  NSString *_renderedSymbol;
  CGFloat _renderedPointSize;
}

+ (void)load {
  Class interop = NSClassFromString(@"RCTLegacyViewManagerInteropComponentView");
  SEL sel = NSSelectorFromString(@"supportLegacyViewManagerWithName:");
  if (interop && [interop respondsToSelector:sel]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    [interop performSelector:sel withObject:@"SiarrIcon"];
#pragma clang diagnostic pop
  }
}

static NSString *symbolForName(NSString *name) {
  static NSDictionary<NSString *, NSString *> *map;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    map = @{
      @"settings": @"gearshape.fill",
      @"gear": @"gearshape.fill",
      @"play": @"play.fill",
      @"play_arrow": @"play.fill",
      @"pause": @"pause.fill",
      @"rewind": @"backward.fill",
      @"forward": @"forward.fill",
      @"prev": @"backward.end.fill",
      @"next": @"forward.end.fill",
      @"restart": @"arrow.counterclockwise",
      @"trailer": @"film",
      @"more": @"ellipsis",
      @"heart": @"heart.fill",
      @"check": @"checkmark",
      @"star": @"star.fill",
      @"clock": @"clock",
      @"home": @"house.fill",
      @"tv": @"tv",
      @"user": @"person.crop.circle",
      @"search": @"magnifyingglass",
      @"arrow": @"chevron.right",
      @"arrow_right": @"arrow.right",
      @"chevron_down": @"chevron.down",
      @"shuffle": @"shuffle",
      @"info": @"info.circle",
      @"captions": @"captions.bubble",
      @"volume": @"speaker.wave.2.fill",
      @"queue": @"list.bullet",
      @"video": @"play.rectangle.fill",
      @"eye": @"eye.fill",
      @"eye_off": @"eye.slash.fill",
      @"skip_circle": @"arrow.clockwise",
      @"rt_fresh": @"flame.fill",
      @"rt_rotten": @"leaf.fill"
    };
  });
  return name ? map[name] : nil;
}

- (instancetype)initWithFrame:(CGRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.contentMode = UIViewContentModeScaleAspectFit;
    self.clipsToBounds = YES;
  }
  return self;
}

- (void)refreshSymbol {
  NSString *symbol = symbolForName(self.iconName);
  if (!symbol) {
    _renderedSymbol = nil;
    _renderedPointSize = 0.0;
    self.image = nil;
    return;
  }
  CGFloat side = MIN(self.bounds.size.width, self.bounds.size.height);
  CGFloat pointSize = side > 0 ? side : 18.0;
  self.tintColor = self.iconTint ?: UIColor.whiteColor;
  if ([_renderedSymbol isEqualToString:symbol] && fabs(_renderedPointSize - pointSize) < 0.5) {
    return;
  }
  _renderedSymbol = symbol;
  _renderedPointSize = pointSize;
  UIImageSymbolConfiguration *config = [UIImageSymbolConfiguration configurationWithPointSize:pointSize weight:UIImageSymbolWeightMedium];
  UIImage *img = [UIImage systemImageNamed:symbol withConfiguration:config];
  self.image = [img imageWithRenderingMode:UIImageRenderingModeAlwaysTemplate];
}

- (void)layoutSubviews {
  [super layoutSubviews];
  [self refreshSymbol];
}

- (void)setIconName:(NSString *)iconName {
  if (_iconName == iconName || [_iconName isEqualToString:iconName]) return;
  _iconName = [iconName copy];
  [self refreshSymbol];
}

- (void)setIconTint:(UIColor *)iconTint {
  _iconTint = iconTint;
  self.tintColor = iconTint ?: UIColor.whiteColor;
}

@end

@interface SiarrIconManager : RCTViewManager
@end

@implementation SiarrIconManager

RCT_EXPORT_MODULE(SiarrIcon)

- (UIView *)view {
  return [[SiarrIconView alloc] initWithFrame:CGRectZero];
}

RCT_CUSTOM_VIEW_PROPERTY(name, NSString, SiarrIconView) {
  view.iconName = json ? [RCTConvert NSString:json] : nil;
}

RCT_CUSTOM_VIEW_PROPERTY(tintColor, UIColor, SiarrIconView) {
  view.iconTint = json ? [RCTConvert UIColor:json] : UIColor.whiteColor;
}

@end

@interface SiarrFadeMaskView : UIView
@end

@implementation SiarrFadeMaskView {
  CAGradientLayer *_maskLayer;
}

+ (void)load {
  Class interop = NSClassFromString(@"RCTLegacyViewManagerInteropComponentView");
  SEL sel = NSSelectorFromString(@"supportLegacyViewManagerWithName:");
  if (interop && [interop respondsToSelector:sel]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    [interop performSelector:sel withObject:@"SiarrFadeMask"];
#pragma clang diagnostic pop
  }
}

- (instancetype)initWithFrame:(CGRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.backgroundColor = UIColor.clearColor;
    self.opaque = NO;
    _maskLayer = [CAGradientLayer layer];
    _maskLayer.startPoint = CGPointMake(0.5, 0.0);
    _maskLayer.endPoint = CGPointMake(0.5, 1.0);
    _maskLayer.colors = @[
      (id)[UIColor.whiteColor colorWithAlphaComponent:1.0].CGColor,
      (id)[UIColor.whiteColor colorWithAlphaComponent:1.0].CGColor,
      (id)[UIColor.whiteColor colorWithAlphaComponent:0.42].CGColor,
      (id)[UIColor.whiteColor colorWithAlphaComponent:0.0].CGColor
    ];
    _maskLayer.locations = @[@0.0, @0.54, @0.82, @1.0];
    self.layer.mask = _maskLayer;
  }
  return self;
}

- (void)layoutSubviews {
  [super layoutSubviews];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  _maskLayer.frame = self.bounds;
  [CATransaction commit];
}

@end

@interface SiarrFadeMaskManager : RCTViewManager
@end

@implementation SiarrFadeMaskManager

RCT_EXPORT_MODULE(SiarrFadeMask)

- (UIView *)view {
  return [[SiarrFadeMaskView alloc] initWithFrame:CGRectZero];
}

@end

// Lightweight 256x144 (~144 KB) Bayer-dithered bilinearly GPU-upscaled dynamic colour glow view for iOS,
// matching Android TV & Tizen's exact 4-corner radial geometry without multi-megabyte full-screen CSS layers.
@interface SiarrSceneView : UIView
@property (nonatomic, assign) BOOL animate;
- (void)applyPalette:(nullable NSArray<NSNumber *> *)palette;
@end

@implementation SiarrSceneView {
  int32_t _lastCool;
  int32_t _lastDark;
  int32_t _lastBright;
  BOOL _hasPalette;
  BOOL _hasRendered;
}

+ (void)load {
  Class interop = NSClassFromString(@"RCTLegacyViewManagerInteropComponentView");
  SEL sel = NSSelectorFromString(@"supportLegacyViewManagerWithName:");
  if (interop && [interop respondsToSelector:sel]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    [interop performSelector:sel withObject:@"SiarrScene"];
#pragma clang diagnostic pop
  }
}

- (instancetype)initWithFrame:(CGRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.userInteractionEnabled = NO;
    self.backgroundColor = [UIColor colorWithRed:5.0/255.0 green:5.0/255.0 blue:6.0/255.0 alpha:1.0];
    self.layer.magnificationFilter = kCAFilterLinear;
    self.layer.contentsGravity = kCAGravityResize;
    _animate = YES;
  }
  return self;
}

static inline uint8_t clampByte(float v) {
  int i = (int)(v + 0.5f);
  return (uint8_t)(i < 0 ? 0 : (i > 255 ? 255 : i));
}

static CGImageRef createSiarrSceneImage(BOOL hasColors, int32_t cool, int32_t dark, int32_t bright) {
  static const float kBayer4[16] = {
    -0.46875f,  0.03125f, -0.34375f,  0.15625f,
     0.28125f, -0.21875f,  0.40625f, -0.09375f,
    -0.28125f,  0.21875f, -0.40625f,  0.09375f,
     0.46875f, -0.03125f,  0.34375f, -0.15625f
  };
  const size_t W = 256;
  const size_t H = 144;
  uint8_t *buf = (uint8_t *)malloc(W * H * 4);
  if (!buf) return NULL;

  const float invR = 1.0f / ((float)W * 0.8f);
  const float c0r = (float)((cool >> 16) & 0xFF), c0g = (float)((cool >> 8) & 0xFF), c0b = (float)(cool & 0xFF);
  const float c1r = (float)((dark >> 16) & 0xFF), c1g = (float)((dark >> 8) & 0xFF), c1b = (float)(dark & 0xFF);
  const float c2r = (float)((bright >> 16) & 0xFF), c2g = (float)((bright >> 8) & 0xFF), c2b = (float)(bright & 0xFF);

  size_t off = 0;
  for (size_t y = 0; y < H; y++) {
    const size_t bRow = (y & 3) << 2;
    const float py = (float)y + 0.5f;
    const float dyB = py - (float)H;
    const float dyT = py;
    for (size_t x = 0; x < W; x++) {
      float r = 5.0f, g = 5.0f, b = 6.0f;
      if (hasColors) {
        const float px = (float)x + 0.5f;
        const float dxR = px - (float)W;
        // Top-Left (cool, 0.40)
        float t = 1.0f - sqrtf(px * px + dyT * dyT) * invR;
        if (t > 0.0f) { float a = 0.40f * t, inv = 1.0f - a; r = c0r * a + r * inv; g = c0g * a + g * inv; b = c0b * a + b * inv; }
        // Bottom-Right (dark, 0.40)
        t = 1.0f - sqrtf(dxR * dxR + dyB * dyB) * invR;
        if (t > 0.0f) { float a = 0.40f * t, inv = 1.0f - a; r = c1r * a + r * inv; g = c1g * a + g * inv; b = c1b * a + b * inv; }
        // Bottom-Left (black, 1.0)
        t = 1.0f - sqrtf(px * px + dyB * dyB) * invR;
        if (t > 0.0f) { float inv = 1.0f - t; r *= inv; g *= inv; b *= inv; }
        // Top-Right (bright, 0.35)
        t = 1.0f - sqrtf(dxR * dxR + dyT * dyT) * invR;
        if (t > 0.0f) { float a = 0.35f * t, inv = 1.0f - a; r = c2r * a + r * inv; g = c2g * a + g * inv; b = c2b * a + b * inv; }
      }
      const float d = kBayer4[bRow | (x & 3)];
      buf[off]     = clampByte(r + d);
      buf[off + 1] = clampByte(g + d);
      buf[off + 2] = clampByte(b + d);
      buf[off + 3] = 255;
      off += 4;
    }
  }

  CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = cs ? CGBitmapContextCreate(buf, W, H, 8, W * 4, cs,
    (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big) : NULL;
  CGImageRef img = ctx ? CGBitmapContextCreateImage(ctx) : NULL;
  if (ctx) CGContextRelease(ctx);
  if (cs) CGColorSpaceRelease(cs);
  free(buf);
  return img;
}

- (void)applyPalette:(nullable NSArray<NSNumber *> *)palette {
  BOOL hasColors = palette.count >= 3;
  int32_t cool = hasColors ? palette[0].intValue : 0;
  int32_t dark = hasColors ? palette[1].intValue : 0;
  int32_t bright = hasColors ? palette[2].intValue : 0;
  if (_hasRendered && _hasPalette == hasColors && _lastCool == cool && _lastDark == dark && _lastBright == bright) {
    return;
  }
  _hasPalette = hasColors;
  _lastCool = cool;
  _lastDark = dark;
  _lastBright = bright;

  CGImageRef img = createSiarrSceneImage(hasColors, cool, dark, bright);
  if (!img) return;
  if (_hasRendered && self.animate) {
    CATransition *fade = [CATransition animation];
    fade.type = kCATransitionFade;
    fade.duration = 0.6;
    fade.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.4f :0.0f :0.2f :1.0f];
    [self.layer addAnimation:fade forKey:@"siarrSceneFade"];
    self.layer.contents = (__bridge id)img;
  } else {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [self.layer removeAnimationForKey:@"siarrSceneFade"];
    self.layer.contents = (__bridge id)img;
    [CATransaction commit];
  }
  CGImageRelease(img);
  _hasRendered = YES;
}

@end

@interface SiarrSceneManager : RCTViewManager
@end

@implementation SiarrSceneManager

RCT_EXPORT_MODULE(SiarrScene)

- (UIView *)view {
  return [[SiarrSceneView alloc] initWithFrame:CGRectZero];
}

RCT_CUSTOM_VIEW_PROPERTY(palette, NSArray, SiarrSceneView) {
  [view applyPalette:json ? [RCTConvert NSNumberArray:json] : nil];
}

RCT_CUSTOM_VIEW_PROPERTY(animate, BOOL, SiarrSceneView) {
  view.animate = json ? [RCTConvert BOOL:json] : YES;
}

@end
