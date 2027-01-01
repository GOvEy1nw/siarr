#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>
#import <React/RCTConvert.h>
#import <React/RCTViewManager.h>

// Exact split-stroke geometric "siarr" wordmark vector paths from siarr_sign_in_banner.xml (951 x 219).
static const CGFloat kSiarrLogoW = 951.0;
static const CGFloat kSiarrLogoH = 219.0;

static void siarrAppendSvgPath(CGMutablePathRef path, const char *d, CGAffineTransform xf) {
  const char *p = d;
  char cmd = 0;
  while (*p) {
    while (*p == ' ' || *p == ',' || *p == '\t' || *p == '\n' || *p == '\r') p++;
    if (!*p) break;
    if ((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z')) {
      cmd = *p++;
      if (cmd == 'Z' || cmd == 'z') {
        CGPathCloseSubpath(path);
        continue;
      }
    }
    if (cmd == 'M' || cmd == 'L') {
      char *end = NULL;
      double x = strtod(p, &end);
      p = end;
      while (*p == ' ' || *p == ',') p++;
      double y = strtod(p, &end);
      p = end;
      if (cmd == 'M') {
        CGPathMoveToPoint(path, &xf, (CGFloat)x, (CGFloat)y);
        cmd = 'L';
      } else {
        CGPathAddLineToPoint(path, &xf, (CGFloat)x, (CGFloat)y);
      }
    } else if (cmd == 'C') {
      double v[6];
      for (int i = 0; i < 6; i++) {
        while (*p == ' ' || *p == ',') p++;
        char *end = NULL;
        v[i] = strtod(p, &end);
        p = end;
      }
      CGPathAddCurveToPoint(path, &xf, (CGFloat)v[0], (CGFloat)v[1], (CGFloat)v[2], (CGFloat)v[3], (CGFloat)v[4], (CGFloat)v[5]);
    } else {
      break;
    }
  }
}

static CGPathRef siarrSharedLogoPath(void) {
  static CGPathRef shared;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    static const char *const kTopPath =
      "M929.161,252.647L929.428,252.914L929.422,252.928C930.537,254.218 931.012,255.997 930.601,257.737C930.339,258.85 929.745,259.814 928.939,260.537L930.185,259.888L921.326,272.544C920.308,273.999 918.644,274.865 916.868,274.865C915.845,274.865 914.864,274.578 914.022,274.061C913.782,273.966 913.549,273.854 913.325,273.726C912.73,273.386 912.056,273.007 911.295,272.584C908.722,271.395 905.816,270.293 902.578,269.27C891.709,265.857 879.22,264.178 865.118,264.178L862.157,264.177C860.407,264.352 858.615,264.527 856.767,264.704C851.674,265.479 847.04,266.706 842.871,268.405C831.296,273.261 825.419,281.575 825.419,293.471C825.419,300.322 829.163,306.046 836.161,310.941C842.33,315.201 854.004,320.532 871.127,327.056L877.448,329.443L877.545,329.482L883.874,332.013C888.657,333.926 892.914,335.745 896.645,337.467C906.26,341.882 914.198,346.56 920.481,351.466C928.901,357.938 935.18,365.388 939.371,373.769C940.076,375.18 940.134,376.827 939.531,378.284C938.928,379.741 937.722,380.865 936.225,381.364C931.622,382.899 926.646,384.586 921.319,386.428C918.844,387.283 916.111,386.255 914.814,383.98C912.059,379.149 908.045,374.834 902.825,370.985C895.46,365.625 881.754,359.199 861.771,351.57L861.737,351.556L850.909,347.338L850.884,347.328C846.805,345.715 843.201,344.245 840.072,342.917L839.959,342.868C831.878,339.222 825.233,335.461 820.007,331.617C805.952,321.465 799.068,308.696 799.068,293.471C799.068,273.793 807.266,258.949 823.594,248.9C835.477,241.551 849.31,237.827 865.118,237.827C882.715,237.827 898.318,240.137 911.916,244.694C916.422,246.098 920.476,247.707 924.083,249.511C924.141,249.54 924.198,249.57 924.255,249.601C925.321,250.182 926.298,250.764 927.186,251.343L927.739,251.62C928.277,251.889 928.755,252.238 929.161,252.647ZM926.539,261.787C926.274,261.848 926.003,261.89 925.727,261.911L925.728,262.209L926.539,261.787ZM914.304,274.164C914.304,274.164 914.159,274.114 914.159,274.114C915.261,274.734 916.216,274.757 916.576,274.738L916.537,274.721C915.758,274.694 914.993,274.499 914.295,274.15C914.299,274.152 914.298,274.162 914.304,274.164L914.304,274.164ZM922.599,261.237C923.629,261.859 924.551,261.947 925.006,261.945L924.939,261.915C924.221,261.867 923.519,261.676 922.873,261.353L922.61,261.222L922.599,261.237ZM912.953,273.203L912.892,273.138L912.884,273.135L912.953,273.203ZM1049.999,341.608L1049.999,250.721C1049.999,247.716 1052.435,245.28 1055.44,245.28L1070.909,245.28C1073.914,245.28 1076.35,247.716 1076.35,250.721L1076.35,338.078C1076.35,340.627 1074.58,342.835 1072.092,343.389C1065.668,344.82 1060.345,346.047 1056.682,346.906C1055.064,347.285 1053.362,346.904 1052.06,345.872C1050.758,344.84 1049.999,343.269 1049.999,341.608ZM1186.144,315.536C1191.484,299.091 1200.733,284.258 1213.93,271.061C1236.183,248.808 1262.967,237.686 1294.278,237.686C1325.591,237.686 1352.328,248.81 1374.485,271.061C1386.472,282.998 1395.214,296.274 1400.745,310.868C1401.407,312.615 1401.126,314.58 1400.001,316.071C1398.877,317.563 1397.065,318.374 1395.204,318.218C1389.129,317.711 1383.325,317.28 1377.964,316.945C1375.994,316.821 1374.246,315.642 1373.394,313.861C1369.204,305.096 1363.386,297.008 1355.962,289.584C1338.93,272.553 1318.369,264.037 1294.278,264.037C1270.187,264.037 1249.625,272.553 1232.594,289.584C1224.171,298.007 1217.816,307.285 1213.558,317.435C1212.789,319.27 1211.078,320.539 1209.098,320.742C1204.353,321.23 1199.769,321.726 1195.49,322.212C1194.701,322.302 1193.517,322.436 1191.956,322.62C1190.114,322.837 1188.288,322.101 1187.112,320.667C1185.936,319.234 1185.571,317.3 1186.144,315.536ZM1518.658,330.252C1519.841,305.509 1529.368,284.18 1547.268,266.28C1566.426,247.122 1589.506,237.546 1616.506,237.546C1625.041,237.546 1633.428,238.637 1641.666,240.821C1644.051,241.453 1645.713,243.612 1645.713,246.08L1645.713,262.112C1645.713,263.854 1644.879,265.49 1643.469,266.514C1642.059,267.538 1640.245,267.825 1638.588,267.286C1631.358,264.934 1623.998,263.756 1616.506,263.756C1596.734,263.756 1579.88,270.767 1565.943,284.791L1565.931,284.803C1552.34,298.394 1545.325,314.682 1544.905,333.673C1544.869,335.285 1544.12,336.799 1542.859,337.805C1541.598,338.811 1539.956,339.206 1538.375,338.883C1533.668,337.921 1528.562,336.907 1523.071,335.856C1520.41,335.347 1518.529,332.958 1518.658,330.252ZM1706.156,380.901L1706.156,335.518C1706.156,308.518 1715.732,285.438 1734.89,266.28C1754.048,247.122 1777.128,237.546 1804.128,237.546C1812.663,237.546 1821.05,238.637 1829.288,240.821C1831.673,241.453 1833.335,243.612 1833.335,246.08L1833.335,262.112C1833.335,263.854 1832.5,265.49 1831.091,266.514C1829.681,267.538 1827.867,267.825 1826.21,267.286C1818.98,264.934 1811.619,263.756 1804.128,263.756C1784.356,263.756 1767.502,270.767 1753.565,284.791L1753.553,284.803C1739.524,298.832 1732.506,315.737 1732.506,335.518L1732.506,386.294C1732.506,388.061 1731.648,389.718 1730.204,390.738C1728.761,391.757 1726.912,392.012 1725.246,391.421C1720.279,389.659 1715.135,387.864 1709.834,386.048C1707.634,385.295 1706.156,383.226 1706.156,380.901Z";
    static const char *const kBottomPath =
      "M1732.506,410.969L1732.506,451.533C1732.506,454.538 1730.07,456.974 1727.065,456.974L1711.597,456.974C1708.592,456.974 1706.156,454.538 1706.156,451.533L1706.156,406.574C1706.156,404.873 1706.951,403.271 1708.305,402.242C1709.659,401.213 1711.416,400.876 1713.054,401.332C1718.434,402.828 1723.618,404.304 1728.582,405.744C1730.907,406.418 1732.506,408.548 1732.506,410.969ZM1544.885,370.515L1544.885,451.533C1544.885,454.538 1542.448,456.974 1539.443,456.974L1523.975,456.974C1520.97,456.974 1518.534,454.538 1518.534,451.533L1518.534,368.362C1518.534,366.792 1519.211,365.299 1520.393,364.266C1521.574,363.233 1523.144,362.76 1524.699,362.969C1530.239,363.713 1535.377,364.438 1540.213,365.129C1542.893,365.511 1544.885,367.807 1544.885,370.515ZM1407.86,357.658L1407.86,451.674C1407.86,454.679 1405.423,457.115 1402.418,457.115L1386.95,457.115C1383.945,457.115 1381.509,454.679 1381.509,451.674L1381.508,423.772C1373.004,434.065 1362.846,442.679 1351.033,449.616L1351.003,449.633C1333.473,459.777 1314.565,464.849 1294.278,464.849C1262.97,464.849 1236.189,453.776 1213.939,431.624L1213.922,431.607C1194.145,411.742 1183.211,388.26 1181.08,361.18C1180.967,359.737 1181.433,358.308 1182.375,357.209C1183.318,356.111 1184.66,355.433 1186.103,355.327C1188.29,355.165 1189.972,355.044 1191.149,354.951C1194.718,354.667 1198.189,354.407 1201.55,354.168C1204.528,353.957 1207.12,356.183 1207.359,359.159C1209.029,379.885 1217.452,397.81 1232.594,412.952C1249.625,429.983 1270.187,438.499 1294.278,438.499C1318.369,438.499 1338.93,429.983 1355.962,412.952C1371.681,397.232 1380.156,378.511 1381.358,356.774C1381.521,353.824 1384.008,351.544 1386.961,351.636C1392.437,351.807 1397.675,352.006 1402.654,352.222C1405.565,352.348 1407.86,354.745 1407.86,357.658ZM1076.35,374.385L1076.35,451.533C1076.35,454.538 1073.914,456.974 1070.909,456.974L1055.44,456.974C1052.435,456.974 1049.999,454.538 1049.999,451.533L1049.999,376.939C1049.999,374.285 1051.914,372.018 1054.53,371.574C1060.077,370.633 1065.257,369.781 1070.048,369.013C1071.621,368.761 1073.226,369.211 1074.439,370.245C1075.652,371.278 1076.35,372.792 1076.35,374.385ZM945.653,401.659C945.642,418.632 939.613,433.033 927.574,444.866C914.161,458.076 895.867,464.849 872.572,464.849C850.363,464.849 827.089,457.134 802.825,441.481C801.608,440.696 800.755,439.458 800.453,438.042C800.151,436.627 800.426,435.149 801.217,433.936L809.655,420.999C811.291,418.49 814.647,417.775 817.163,419.399C836.76,432.049 855.201,438.499 872.572,438.499C887.844,438.499 899.872,434.702 908.529,426.73C914.82,420.859 918.364,413.723 919.137,405.31C919.344,403.046 920.938,401.15 923.132,400.555C928.507,399.1 933.746,397.712 938.845,396.388C940.476,395.965 942.211,396.321 943.543,397.352C944.875,398.384 945.654,399.974 945.653,401.659Z";

    CGMutablePathRef combined = CGPathCreateMutable();
    // Android VectorDrawable nested group transforms:
    // translate(-484.784153, -430.560339) * translate(0, -24) * translate(-249.51368, 236.269605 or 246.269605) * scale(0.918943)
    const CGFloat s = (CGFloat)0.918943;
    const CGFloat tx = (CGFloat)(-484.784153 - 249.51368);
    CGAffineTransform topXf = CGAffineTransformMake(s, 0, 0, s, tx, (CGFloat)(-430.560339 - 24.0 + 236.269605));
    CGAffineTransform botXf = CGAffineTransformMake(s, 0, 0, s, tx, (CGFloat)(-430.560339 - 24.0 + 246.269605));
    siarrAppendSvgPath(combined, kTopPath, topXf);
    siarrAppendSvgPath(combined, kBottomPath, botXf);
    shared = CGPathCreateCopy(combined);
    CGPathRelease(combined);
  });
  return shared;
}

@interface SiarrLoadingLogoView : UIView
@property (nonatomic, strong) UIColor *logoColor;
@property (nonatomic, assign) BOOL animate;
@end

@implementation SiarrLoadingLogoView {
  CAGradientLayer *_gradient;
  CAShapeLayer *_mask;
}

+ (void)load {
  Class interop = NSClassFromString(@"RCTLegacyViewManagerInteropComponentView");
  SEL sel = NSSelectorFromString(@"supportLegacyViewManagerWithName:");
  if (interop && [interop respondsToSelector:sel]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Warc-performSelector-leaks"
    [interop performSelector:sel withObject:@"SiarrLoadingLogo"];
#pragma clang diagnostic pop
  }
}

- (instancetype)initWithFrame:(CGRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.backgroundColor = UIColor.clearColor;
    self.userInteractionEnabled = NO;
    _logoColor = [UIColor colorWithRed:0xf2 / 255.0 green:0xf2 / 255.0 blue:0xf2 / 255.0 alpha:1.0];
    _animate = YES;

    _gradient = [CAGradientLayer layer];
    _gradient.startPoint = CGPointMake(0.0, 0.2);
    _gradient.endPoint = CGPointMake(1.0, 0.8);
    _mask = [CAShapeLayer layer];
    _mask.fillRule = kCAFillRuleEvenOdd;
    _gradient.mask = _mask;
    [self.layer addSublayer:_gradient];
    [self updateColorsAndAnimation];
  }
  return self;
}

- (void)updateColorsAndAnimation {
  UIColor *base = _logoColor ?: UIColor.whiteColor;
  [_gradient removeAnimationForKey:@"siarrShimmer"];
  if (_animate) {
    UIColor *dim = [base colorWithAlphaComponent:CGColorGetAlpha(base.CGColor) * 0.3];
    _gradient.colors = @[(__bridge id)dim.CGColor, (__bridge id)base.CGColor, (__bridge id)dim.CGColor];
    _gradient.locations = @[@(-0.4), @(-0.1), @(0.2)];
    if (self.window) {
      CABasicAnimation *anim = [CABasicAnimation animationWithKeyPath:@"locations"];
      anim.fromValue = @[@(-0.6), @(-0.3), @(0.0)];
      anim.toValue = @[@(1.0), @(1.3), @(1.6)];
      anim.duration = 1.6;
      anim.repeatCount = HUGE_VALF;
      anim.removedOnCompletion = NO;
      [_gradient addAnimation:anim forKey:@"siarrShimmer"];
    }
  } else {
    _gradient.colors = @[(__bridge id)base.CGColor, (__bridge id)base.CGColor];
    _gradient.locations = @[@(0.0), @(1.0)];
  }
}

- (void)didMoveToWindow {
  [super didMoveToWindow];
  [self updateColorsAndAnimation];
}

- (void)setLogoColor:(UIColor *)logoColor {
  _logoColor = logoColor ?: UIColor.whiteColor;
  [self updateColorsAndAnimation];
}

- (void)setAnimate:(BOOL)animate {
  if (_animate == animate) return;
  _animate = animate;
  [self updateColorsAndAnimation];
}

- (void)layoutSubviews {
  [super layoutSubviews];
  CGRect b = self.bounds;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  _gradient.frame = b;
  _mask.frame = b;
  if (b.size.width > 0 && b.size.height > 0) {
    CGFloat scale = MIN(b.size.width / kSiarrLogoW, b.size.height / kSiarrLogoH);
    CGFloat drawW = kSiarrLogoW * scale;
    CGFloat drawH = kSiarrLogoH * scale;
    CGFloat left = (b.size.width - drawW) * 0.5;
    CGFloat top = (b.size.height - drawH) * 0.5;
    CGAffineTransform fit = CGAffineTransformMake(scale, 0, 0, scale, left, top);
    CGPathRef fitted = CGPathCreateCopyByTransformingPath(siarrSharedLogoPath(), &fit);
    _mask.path = fitted;
    CGPathRelease(fitted);
  }
  [CATransaction commit];
}

@end

@interface SiarrLoadingLogoManager : RCTViewManager
@end

@implementation SiarrLoadingLogoManager

RCT_EXPORT_MODULE(SiarrLoadingLogo)

- (UIView *)view {
  return [[SiarrLoadingLogoView alloc] initWithFrame:CGRectZero];
}

RCT_CUSTOM_VIEW_PROPERTY(color, UIColor, SiarrLoadingLogoView) {
  view.logoColor = json ? [RCTConvert UIColor:json] : [UIColor colorWithRed:0xf2 / 255.0 green:0xf2 / 255.0 blue:0xf2 / 255.0 alpha:1.0];
}

RCT_CUSTOM_VIEW_PROPERTY(animate, BOOL, SiarrLoadingLogoView) {
  view.animate = json ? [RCTConvert BOOL:json] : YES;
}

@end
