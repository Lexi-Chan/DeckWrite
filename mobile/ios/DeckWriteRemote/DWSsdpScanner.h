#import <Foundation/Foundation.h>
#import "DWHost.h"

typedef void (^DWHostFoundBlock)(DWHost *host);
typedef void (^DWScanDoneBlock)(NSArray *hosts, NSString *note);

@interface DWSsdpScanner : NSObject

+ (void)scanNetworkWithFoundBlock:(DWHostFoundBlock)onFound
                        doneBlock:(DWScanDoneBlock)onDone;

+ (void)probeManualInput:(NSString *)rawInput
              completion:(void (^)(DWHost *host))completion;

@end
