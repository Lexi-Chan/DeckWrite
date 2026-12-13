#import <Foundation/Foundation.h>

@interface DWHost : NSObject
@property (nonatomic, copy) NSString *baseUrl;
@property (nonatomic, copy) NSString *friendlyName;
@property (nonatomic, copy) NSString *hostOs;
@property (nonatomic, copy) NSString *hostname;
@property (nonatomic, copy) NSString *udn;
@property (nonatomic, copy) NSString *discoverySource;
@property (nonatomic, assign) BOOL otgMode;
@property (nonatomic, copy) NSString *otgToken;
@end
