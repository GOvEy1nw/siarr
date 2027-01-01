#import <React/RCTBridgeModule.h>
#import <Security/Security.h>
#import <CommonCrypto/CommonDigest.h>

@interface SiarrStorage : NSObject <RCTBridgeModule>
@end

@implementation SiarrStorage
RCT_EXPORT_MODULE(SiarrIptvStorage)

+ (BOOL)requiresMainQueueSetup { return NO; }

// Purge orphaned Keychain items if the app was uninstalled and reinstalled.
static void ensureFreshInstallKeychainHygiene(void) {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    NSFileManager *fm = NSFileManager.defaultManager;
    NSURL *appSupport = [fm URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
    if (!appSupport) return;
    [fm createDirectoryAtURL:appSupport withIntermediateDirectories:YES attributes:nil error:nil];
    NSURL *marker = [appSupport URLByAppendingPathComponent:@"siarr-keychain-init.v1"];
    if (![fm fileExistsAtPath:marker.path]) {
      NSString *service = NSBundle.mainBundle.bundleIdentifier ?: @"com.siarr.ios";
      NSDictionary *purgeQuery = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: service
      };
      SecItemDelete((__bridge CFDictionaryRef)purgeQuery);
      [@"1" writeToURL:marker atomically:YES encoding:NSUTF8StringEncoding error:nil];
      [marker setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
    }
  });
}

// Match the native profile store contract. Scope strings can contain server
// addresses, so use an opaque account key instead of exposing them in metadata.
static NSDictionary *queryForScope(NSString *scope) {
  ensureFreshInstallKeychainHygiene();
  NSData *data = [scope dataUsingEncoding:NSUTF8StringEncoding];
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  return @{
    (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService: NSBundle.mainBundle.bundleIdentifier ?: @"com.siarr.ios",
    (__bridge id)kSecAttrAccount: [[NSData dataWithBytes:digest length:sizeof(digest)] base64EncodedStringWithOptions:0]
  };
}

RCT_EXPORT_METHOD(read:(NSString *)scope
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSMutableDictionary *query = [queryForScope(scope) mutableCopy];
  query[(__bridge id)kSecReturnData] = @YES;
  CFTypeRef result = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  if (status == errSecItemNotFound) {
    resolve(nil);
  } else if (status == errSecSuccess) {
    resolve([[NSString alloc] initWithData:CFBridgingRelease(result) encoding:NSUTF8StringEncoding]);
  } else {
    reject(@"storage_read", @"Saved data unavailable", nil);
  }
}

RCT_EXPORT_METHOD(write:(NSString *)scope value:(NSString * _Nullable)value
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSDictionary *query = queryForScope(scope);
  OSStatus status;
  if (value == nil) {
    status = SecItemDelete((__bridge CFDictionaryRef)query);
    if (status == errSecItemNotFound) status = errSecSuccess;
  } else {
    NSDictionary *attributes = @{
      (__bridge id)kSecValueData: [value dataUsingEncoding:NSUTF8StringEncoding],
      (__bridge id)kSecAttrAccessible: (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    };
    status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
    if (status == errSecItemNotFound) {
      NSMutableDictionary *item = [query mutableCopy];
      [item addEntriesFromDictionary:attributes];
      status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
    }
  }
  if (status == errSecSuccess) resolve(nil);
  else reject(@"storage_write", @"Saved data could not be changed", nil);
}
@end
