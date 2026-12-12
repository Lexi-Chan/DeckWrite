#import "DWSsdpScanner.h"
#import <arpa/inet.h>
#import <ifaddrs.h>
#import <netdb.h>
#import <sys/socket.h>
#import <unistd.h>

@interface DWDeviceXmlParser : NSObject <NSXMLParserDelegate>
@property (nonatomic, copy) NSString *currentElement;
@property (nonatomic, strong) NSMutableString *buffer;
@property (nonatomic, copy) NSString *friendlyName;
@property (nonatomic, copy) NSString *manufacturer;
@property (nonatomic, copy) NSString *udn;
@property (nonatomic, copy) NSString *hostOs;
@property (nonatomic, copy) NSString *hostname;
@end

@implementation DWDeviceXmlParser

- (void)parser:(NSXMLParser *)parser didStartElement:(NSString *)elementName namespaceURI:(NSString *)namespaceURI qualifiedName:(NSString *)qName attributes:(NSDictionary *)attributeDict {
    self.currentElement = elementName;
    self.buffer = [NSMutableString string];
}

- (void)parser:(NSXMLParser *)parser foundCharacters:(NSString *)string {
    if (self.buffer && string) {
        [self.buffer appendString:string];
    }
}

- (void)parser:(NSXMLParser *)parser didEndElement:(NSString *)elementName namespaceURI:(NSString *)namespaceURI qualifiedName:(NSString *)qName {
    NSString *val = [self.buffer stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if ([elementName isEqualToString:@"friendlyName"] && !self.friendlyName) {
        self.friendlyName = val;
    } else if ([elementName isEqualToString:@"manufacturer"]) {
        self.manufacturer = val;
    } else if ([elementName isEqualToString:@"UDN"] && !self.udn) {
        self.udn = val;
    } else if ([elementName isEqualToString:@"hostOs"] || [elementName isEqualToString:@"deckwrite:hostOs"]) {
        self.hostOs = val;
    } else if ([elementName isEqualToString:@"hostname"] || [elementName isEqualToString:@"deckwrite:hostname"]) {
        self.hostname = val;
    }
    self.currentElement = nil;
    self.buffer = nil;
}

@end

@implementation DWSsdpScanner

+ (NSArray *)localSubnetPrefixes {
    NSMutableArray *prefixes = [NSMutableArray array];
    struct ifaddrs *interfaces = NULL;
    if (getifaddrs(&interfaces) == 0) {
        struct ifaddrs *addr = interfaces;
        while (addr != NULL) {
            if (addr->ifa_addr && addr->ifa_addr->sa_family == AF_INET) {
                NSString *name = [NSString stringWithUTF8String:addr->ifa_name];
                if (![name isEqualToString:@"lo0"]) {
                    char buf[INET_ADDRSTRLEN];
                    struct sockaddr_in *sin = (struct sockaddr_in *)addr->ifa_addr;
                    if (inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf))) {
                        NSString *ip = [NSString stringWithUTF8String:buf];
                        NSArray *parts = [ip componentsSeparatedByString:@"."];
                        if (parts.count == 4 && ![ip hasPrefix:@"127."] && ![ip hasPrefix:@"169.254."]) {
                            NSString *prefix = [NSString stringWithFormat:@"%@.%@.%@", parts[0], parts[1], parts[2]];
                            if (![prefixes containsObject:prefix]) {
                                [prefixes addObject:prefix];
                            }
                        }
                    }
                }
            }
            addr = addr->ifa_next;
        }
        freeifaddrs(interfaces);
    }
    return prefixes;
}

+ (DWHost *)syncFetchDeviceXml:(NSString *)xmlUrl source:(NSString *)source {
    NSURL *url = [NSURL URLWithString:xmlUrl];
    if (!url) return nil;

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSData *rxData = nil;
    __block NSInteger statusCode = 0;

    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 1.2;
    cfg.timeoutIntervalForResource = 1.8;
    NSURLSession *sess = [NSURLSession sessionWithConfiguration:cfg];

    NSURLSessionDataTask *task = [sess dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if ([response isKindOfClass:[NSHTTPURLResponse class]]) {
            statusCode = ((NSHTTPURLResponse *)response).statusCode;
        }
        if (!error && statusCode == 200) {
            rxData = data;
        }
        dispatch_semaphore_signal(sem);
    }];
    [task resume];
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)));
    [sess finishTasksAndInvalidate];

    if (!rxData) return nil;

    DWDeviceXmlParser *delegate = [[DWDeviceXmlParser alloc] init];
    NSXMLParser *parser = [[NSXMLParser alloc] initWithData:rxData];
    parser.delegate = delegate;
    [parser parse];

    BOOL isDeckWrite = [delegate.manufacturer isEqualToString:@"DeckWrite"] ||
                       (delegate.friendlyName && [delegate.friendlyName rangeOfString:@"DeckWrite"].location != NSNotFound);
    if (!isDeckWrite) return nil;

    NSString *portPart = url.port ? [NSString stringWithFormat:@":%@", url.port] : @"";
    NSString *baseUrl = [NSString stringWithFormat:@"%@://%@%@", url.scheme ?: @"http", url.host ?: @"", portPart];
    DWHost *host = [[DWHost alloc] init];
    host.baseUrl = baseUrl;
    host.friendlyName = delegate.friendlyName ?: [NSString stringWithFormat:@"DeckWrite (%@)", url.host];
    host.hostOs = delegate.hostOs ?: @"";
    host.hostname = delegate.hostname ?: @"";
    host.udn = delegate.udn ?: @"";
    host.discoverySource = source;
    return host;
}

+ (DWHost *)syncProbeDirectHost:(NSString *)baseUrl source:(NSString *)source {
    NSURL *url = [NSURL URLWithString:[baseUrl stringByAppendingString:@"/api/remote/info"]];
    if (!url) return nil;

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSData *rxData = nil;
    __block NSInteger statusCode = 0;

    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 0.65;
    cfg.timeoutIntervalForResource = 0.9;
    NSURLSession *sess = [NSURLSession sessionWithConfiguration:cfg];

    NSURLSessionDataTask *task = [sess dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if ([response isKindOfClass:[NSHTTPURLResponse class]]) {
            statusCode = ((NSHTTPURLResponse *)response).statusCode;
        }
        if (!error && statusCode == 200) {
            rxData = data;
        }
        dispatch_semaphore_signal(sem);
    }];
    [task resume];
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)));
    [sess finishTasksAndInvalidate];

    if (!rxData) return nil;
    NSDictionary *json = [NSJSONSerialization JSONObjectWithData:rxData options:0 error:nil];
    if (![json isKindOfClass:[NSDictionary class]]) return nil;

    NSDictionary *upnp = [json[@"upnp"] isKindOfClass:[NSDictionary class]] ? json[@"upnp"] : nil;
    NSDictionary *caps = [json[@"capabilities"] isKindOfClass:[NSDictionary class]] ? json[@"capabilities"] : nil;
    if (!upnp && !json[@"jobState"]) return nil;

    DWHost *host = [[DWHost alloc] init];
    host.baseUrl = baseUrl;
    host.friendlyName = [upnp[@"friendlyName"] isKindOfClass:[NSString class]] ? upnp[@"friendlyName"] : @"DeckWrite";
    host.hostOs = [caps[@"hostOs"] isKindOfClass:[NSString class]] ? caps[@"hostOs"] : @"";
    host.hostname = [caps[@"hostname"] isKindOfClass:[NSString class]] ? caps[@"hostname"] : @"";
    host.udn = [upnp[@"udn"] isKindOfClass:[NSString class]] ? upnp[@"udn"] : @"";
    host.discoverySource = source;
    return host;
}

+ (void)scanNetworkWithFoundBlock:(DWHostFoundBlock)onFound
                        doneBlock:(DWScanDoneBlock)onDone {
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        NSMutableDictionary *foundByUrl = [NSMutableDictionary dictionary];
        NSObject *lockObj = [[NSObject alloc] init];

        void (^recordHost)(DWHost *) = ^(DWHost *host) {
            if (!host || !host.baseUrl) return;
            BOOL isNew = NO;
            @synchronized (lockObj) {
                if (!foundByUrl[host.baseUrl]) {
                    foundByUrl[host.baseUrl] = host;
                    isNew = YES;
                }
            }
            if (isNew && onFound) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    onFound(host);
                });
            }
        };

        // 1. BSD UDP Multicast SSDP M-SEARCH (works on iOS 8 through iOS 27)
        int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
        if (sock >= 0) {
            struct timeval tv;
            tv.tv_sec = 0;
            tv.tv_usec = 450000;
            setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

            int ttl = 4;
            setsockopt(sock, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, sizeof(ttl));

            struct sockaddr_in dest;
            memset(&dest, 0, sizeof(dest));
            dest.sin_family = AF_INET;
            dest.sin_port = htons(1900);
            inet_pton(AF_INET, "239.255.255.250", &dest.sin_addr);

            NSArray *targets = @[ @"urn:deckwrite-io:device:DvdRecorder:1", @"ssdp:all" ];
            for (NSString *st in targets) {
                NSString *packet = [NSString stringWithFormat:
                    @"M-SEARCH * HTTP/1.1\r\n"
                    "HOST: 239.255.255.250:1900\r\n"
                    "MAN: \"ssdp:discover\"\r\n"
                    "MX: 2\r\n"
                    "ST: %@\r\n\r\n", st];
                NSData *d = [packet dataUsingEncoding:NSUTF8StringEncoding];
                sendto(sock, d.bytes, d.length, 0, (struct sockaddr *)&dest, sizeof(dest));
            }

            NSTimeInterval deadline = [[NSDate date] timeIntervalSince1970] + 2.4;
            char rxBuf[4096];
            while ([[NSDate date] timeIntervalSince1970] < deadline) {
                struct sockaddr_in fromAddr;
                socklen_t fromLen = sizeof(fromAddr);
                ssize_t n = recvfrom(sock, rxBuf, sizeof(rxBuf) - 1, 0, (struct sockaddr *)&fromAddr, &fromLen);
                if (n <= 0) continue;
                rxBuf[n] = '\0';
                NSString *resp = [NSString stringWithUTF8String:rxBuf];
                if (!resp) continue;

                NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"^LOCATION:\\s*(http://[^\\r\\n]+)" options:NSRegularExpressionCaseInsensitive | NSRegularExpressionAnchorsMatchLines error:nil];
                NSTextCheckingResult *m = [re firstMatchInString:resp options:0 range:NSMakeRange(0, resp.length)];
                if (m && m.numberOfRanges > 1) {
                    NSString *loc = [[resp substringWithRange:[m rangeAtIndex:1]] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if ([loc rangeOfString:@"/upnp/device.xml"].location != NSNotFound ||
                        [resp rangeOfString:@"DeckWrite"].location != NSNotFound) {
                        DWHost *h = [self syncFetchDeviceXml:loc source:@"UPnP SSDP"];
                        recordHost(h);
                    }
                }
            }
            close(sock);
        }

        // 2. Fallback /24 subnet sweep on port 3000 (handles multicast-filtering routers)
        NSArray *prefixes = [self localSubnetPrefixes];
        if (prefixes.count > 0) {
            NSOperationQueue *queue = [[NSOperationQueue alloc] init];
            queue.maxConcurrentOperationCount = 24;
            for (NSString *prefix in prefixes) {
                for (int i = 1; i <= 254; i++) {
                    NSString *candidate = [NSString stringWithFormat:@"http://%@.%d:3000", prefix, i];
                    [queue addOperationWithBlock:^{
                        @synchronized (lockObj) {
                            if (foundByUrl[candidate]) return;
                        }
                        DWHost *h = [self syncProbeDirectHost:candidate source:@"LAN Scan"];
                        recordHost(h);
                    }];
                }
            }
            [queue waitUntilAllOperationsAreFinished];
        }

        NSArray *all;
        @synchronized (lockObj) {
            all = [foundByUrl allValues];
        }
        NSString *note = all.count == 0
            ? @"No DeckWrite computers found. Ensure Wi-Fi matches the host LAN or enter IP:3000 manually."
            : [NSString stringWithFormat:@"Found %lu DeckWrite computer(s).", (unsigned long)all.count];

        if (onDone) {
            dispatch_async(dispatch_get_main_queue(), ^{
                onDone(all, note);
            });
        }
    });
}

+ (void)probeManualInput:(NSString *)rawInput completion:(void (^)(DWHost *host))completion {
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        NSString *clean = [rawInput stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
        DWHost *result = nil;
        if (clean.length > 0) {
            BOOL hadScheme = [clean hasPrefix:@"http://"] || [clean hasPrefix:@"https://"];
            if (!hadScheme) {
                clean = [@"http://" stringByAppendingString:clean];
            }
            while ([clean hasSuffix:@"/"]) {
                clean = [clean substringToIndex:clean.length - 1];
            }
            NSRange schemeEnd = [clean rangeOfString:@"://"];
            NSString *afterScheme = schemeEnd.location != NSNotFound ? [clean substringFromIndex:schemeEnd.location + 3] : clean;
            if (!hadScheme && [afterScheme rangeOfString:@":"].location == NSNotFound) {
                clean = [clean stringByAppendingString:@":3000"];
            }
            result = [self syncFetchDeviceXml:[clean stringByAppendingString:@"/upnp/device.xml"] source:@"Manual / UPnP"];
            if (!result) {
                result = [self syncProbeDirectHost:clean source:@"Manual IP"];
            }
        }
        if (completion) {
            dispatch_async(dispatch_get_main_queue(), ^{
                completion(result);
            });
        }
    });
}

@end
