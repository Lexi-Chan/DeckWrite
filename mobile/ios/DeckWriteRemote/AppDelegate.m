#import "AppDelegate.h"
#import "DWScannerViewController.h"

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    self.window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
    self.window.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];

    DWScannerViewController *scanner = [[DWScannerViewController alloc] init];
    UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:scanner];

    UIColor *barBg = [UIColor colorWithRed:0.055 green:0.067 blue:0.086 alpha:1.0];
    nav.navigationBar.barStyle = UIBarStyleBlack;
    nav.navigationBar.tintColor = [UIColor whiteColor];
    nav.navigationBar.barTintColor = barBg;
    nav.navigationBar.translucent = NO;

    if (@available(iOS 13.0, *)) {
        UINavigationBarAppearance *appearance = [[UINavigationBarAppearance alloc] init];
        [appearance configureWithOpaqueBackground];
        appearance.backgroundColor = barBg;
        appearance.titleTextAttributes = @{ NSForegroundColorAttributeName: [UIColor whiteColor] };
        nav.navigationBar.standardAppearance = appearance;
        nav.navigationBar.scrollEdgeAppearance = appearance;
    } else {
        nav.navigationBar.titleTextAttributes = @{ NSForegroundColorAttributeName: [UIColor whiteColor] };
    }

    self.window.rootViewController = nav;
    [self.window makeKeyAndVisible];
    return YES;
}

@end
