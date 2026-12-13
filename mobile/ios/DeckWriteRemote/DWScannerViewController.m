#import "DWScannerViewController.h"
#import "DWDeckClient.h"
#import "DWDeckViewController.h"
#import "DWHost.h"
#import "DWSsdpScanner.h"

static NSString * const DWLastOtgUrlDefaultsKey = @"deckwrite_last_otg_url";

@interface DWScannerViewController () <UITableViewDataSource, UITableViewDelegate, UITextFieldDelegate>
@property (nonatomic, strong) NSMutableArray *hosts;
@property (nonatomic, strong) UISegmentedControl *modeSegment;
@property (nonatomic, strong) UIView *lanContainer;
@property (nonatomic, strong) UILabel *statusLabel;
@property (nonatomic, strong) UIButton *scanButton;
@property (nonatomic, strong) UITextField *manualField;
@property (nonatomic, strong) UIButton *manualButton;
@property (nonatomic, strong) UITableView *tableView;

@property (nonatomic, strong) UIScrollView *otgScrollView;
@property (nonatomic, strong) UILabel *otgIntroLabel;
@property (nonatomic, strong) UITextField *otgUrlField;
@property (nonatomic, strong) UITextField *otgPasscodeField;
@property (nonatomic, strong) UIButton *otgConnectButton;
@property (nonatomic, strong) UIButton *otgOpenWebButton;
@property (nonatomic, strong) UILabel *otgStatusLabel;

@property (nonatomic, assign) BOOL scanning;
@property (nonatomic, assign) BOOL otgConnecting;
@end

@implementation DWScannerViewController

- (UITextField *)makeStyledFieldWithPlaceholder:(NSString *)placeholder
                                       keyboard:(UIKeyboardType)kb
                                         secure:(BOOL)secure {
    UITextField *tf = [[UITextField alloc] init];
    tf.backgroundColor = [UIColor colorWithRed:0.071 green:0.082 blue:0.106 alpha:1.0];
    tf.textColor = [UIColor whiteColor];
    tf.font = [UIFont systemFontOfSize:13.0];
    tf.attributedPlaceholder = [[NSAttributedString alloc]
        initWithString:placeholder
            attributes:@{ NSForegroundColorAttributeName: [UIColor colorWithWhite:0.45 alpha:1.0] }];
    tf.layer.cornerRadius = 6.0;
    tf.layer.borderColor = [UIColor colorWithWhite:0.18 alpha:1.0].CGColor;
    tf.layer.borderWidth = 1.0;
    tf.keyboardType = kb;
    tf.secureTextEntry = secure;
    tf.autocapitalizationType = UITextAutocapitalizationTypeNone;
    tf.autocorrectionType = UITextAutocorrectionTypeNo;
    tf.leftView = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 8, 10)];
    tf.leftViewMode = UITextFieldViewModeAlways;
    tf.delegate = self;
    return tf;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.title = @"DeckWrite Remote";
    self.view.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];
    self.hosts = [NSMutableArray array];

    self.modeSegment = [[UISegmentedControl alloc] initWithItems:@[ @"LAN / UPnP", @"OTG Anywhere" ]];
    self.modeSegment.selectedSegmentIndex = 0;
    self.modeSegment.tintColor = [UIColor colorWithRed:0.86 green:0.15 blue:0.15 alpha:1.0];
    [self.modeSegment addTarget:self action:@selector(onModeChanged) forControlEvents:UIControlEventValueChanged];
    [self.view addSubview:self.modeSegment];

    // LAN / UPnP Container
    self.lanContainer = [[UIView alloc] init];
    [self.view addSubview:self.lanContainer];

    self.statusLabel = [[UILabel alloc] init];
    self.statusLabel.textColor = [UIColor colorWithWhite:0.70 alpha:1.0];
    self.statusLabel.font = [UIFont systemFontOfSize:13.0];
    self.statusLabel.numberOfLines = 2;
    self.statusLabel.text = @"Ready to scan LAN via UPnP SSDP & HTTP...";
    [self.lanContainer addSubview:self.statusLabel];

    self.scanButton = [UIButton buttonWithType:UIButtonTypeSystem];
    self.scanButton.backgroundColor = [UIColor colorWithRed:0.86 green:0.15 blue:0.15 alpha:1.0];
    [self.scanButton setTitle:@"Scan Network (UPnP + LAN)" forState:UIControlStateNormal];
    [self.scanButton setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    self.scanButton.titleLabel.font = [UIFont boldSystemFontOfSize:15.0];
    self.scanButton.layer.cornerRadius = 8.0;
    [self.scanButton addTarget:self action:@selector(startScan) forControlEvents:UIControlEventTouchUpInside];
    [self.lanContainer addSubview:self.scanButton];

    self.manualField = [self makeStyledFieldWithPlaceholder:@"Manual IP:3000 (e.g. 192.168.1.50:3000)"
                                                   keyboard:UIKeyboardTypeURL
                                                     secure:NO];
    [self.lanContainer addSubview:self.manualField];

    self.manualButton = [UIButton buttonWithType:UIButtonTypeSystem];
    self.manualButton.backgroundColor = [UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0];
    [self.manualButton setTitle:@"Connect" forState:UIControlStateNormal];
    [self.manualButton setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    self.manualButton.titleLabel.font = [UIFont boldSystemFontOfSize:13.0];
    self.manualButton.layer.cornerRadius = 6.0;
    [self.manualButton addTarget:self action:@selector(connectManual) forControlEvents:UIControlEventTouchUpInside];
    [self.lanContainer addSubview:self.manualButton];

    self.tableView = [[UITableView alloc] initWithFrame:CGRectZero style:UITableViewStylePlain];
    self.tableView.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];
    self.tableView.separatorColor = [UIColor colorWithWhite:0.16 alpha:1.0];
    self.tableView.dataSource = self;
    self.tableView.delegate = self;
    [self.lanContainer addSubview:self.tableView];

    // OTG Anywhere Container
    self.otgScrollView = [[UIScrollView alloc] init];
    self.otgScrollView.keyboardDismissMode = UIScrollViewKeyboardDismissModeOnDrag;
    self.otgScrollView.hidden = YES;
    [self.view addSubview:self.otgScrollView];

    self.otgIntroLabel = [[UILabel alloc] init];
    self.otgIntroLabel.textColor = [UIColor colorWithWhite:0.75 alpha:1.0];
    self.otgIntroLabel.font = [UIFont systemFontOfSize:13.0];
    self.otgIntroLabel.numberOfLines = 0;
    self.otgIntroLabel.text = @"OTG Anywhere connects over LTE/5G or public Wi-Fi using your Cloudflare Tunnel URL (trycloudflare.com), HTTPS origin, Tailscale URL, or pasted Phone Pairing link (?pair=CODE).";
    [self.otgScrollView addSubview:self.otgIntroLabel];

    self.otgUrlField = [self makeStyledFieldWithPlaceholder:@"https://xxxx.trycloudflare.com or .../otg?pair=CODE"
                                                   keyboard:UIKeyboardTypeURL
                                                     secure:NO];
    NSString *savedOtgUrl = [[NSUserDefaults standardUserDefaults] stringForKey:DWLastOtgUrlDefaultsKey];
    if (savedOtgUrl.length > 0) {
        self.otgUrlField.text = savedOtgUrl;
    }
    [self.otgScrollView addSubview:self.otgUrlField];

    self.otgPasscodeField = [self makeStyledFieldWithPlaceholder:@"OTG Passcode (optional when using ?pair= link)"
                                                        keyboard:UIKeyboardTypeDefault
                                                          secure:YES];
    [self.otgScrollView addSubview:self.otgPasscodeField];

    self.otgConnectButton = [UIButton buttonWithType:UIButtonTypeSystem];
    self.otgConnectButton.backgroundColor = [UIColor colorWithRed:0.02 green:0.59 blue:0.41 alpha:1.0];
    [self.otgConnectButton setTitle:@"Connect to Home Deck (OTG)" forState:UIControlStateNormal];
    [self.otgConnectButton setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    self.otgConnectButton.titleLabel.font = [UIFont boldSystemFontOfSize:15.0];
    self.otgConnectButton.layer.cornerRadius = 8.0;
    [self.otgConnectButton addTarget:self action:@selector(connectOtg) forControlEvents:UIControlEventTouchUpInside];
    [self.otgScrollView addSubview:self.otgConnectButton];

    self.otgOpenWebButton = [UIButton buttonWithType:UIButtonTypeSystem];
    self.otgOpenWebButton.backgroundColor = [UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0];
    [self.otgOpenWebButton setTitle:@"Open /otg Web App in Safari" forState:UIControlStateNormal];
    [self.otgOpenWebButton setTitleColor:[UIColor colorWithRed:0.58 green:0.77 blue:0.99 alpha:1.0] forState:UIControlStateNormal];
    self.otgOpenWebButton.titleLabel.font = [UIFont boldSystemFontOfSize:13.0];
    self.otgOpenWebButton.layer.cornerRadius = 8.0;
    [self.otgOpenWebButton addTarget:self action:@selector(openOtgWeb) forControlEvents:UIControlEventTouchUpInside];
    [self.otgScrollView addSubview:self.otgOpenWebButton];

    self.otgStatusLabel = [[UILabel alloc] init];
    self.otgStatusLabel.textColor = [UIColor colorWithWhite:0.65 alpha:1.0];
    self.otgStatusLabel.font = [UIFont systemFontOfSize:12.5];
    self.otgStatusLabel.numberOfLines = 0;
    self.otgStatusLabel.text = @"Enter your OTG URL and passcode to watch live video/audio, burn discs, or schedule recordings away from home.";
    [self.otgScrollView addSubview:self.otgStatusLabel];

    [self onModeChanged];
    [self startScan];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGFloat w = self.view.bounds.size.width;
    CGFloat h = self.view.bounds.size.height;
    CGFloat pad = 14.0;
    CGFloat y = 12.0;

    self.modeSegment.frame = CGRectMake(pad, y, w - pad * 2, 34.0);
    y += 42.0;

    CGRect contentFrame = CGRectMake(0, y, w, MAX(120.0, h - y));
    self.lanContainer.frame = contentFrame;
    self.otgScrollView.frame = contentFrame;

    // Layout LAN panel
    CGFloat ly = 0.0;
    self.statusLabel.frame = CGRectMake(pad, ly, w - pad * 2, 36.0);
    ly += 42.0;

    self.scanButton.frame = CGRectMake(pad, ly, w - pad * 2, 42.0);
    ly += 52.0;

    CGFloat btnW = 86.0;
    self.manualField.frame = CGRectMake(pad, ly, w - pad * 2 - btnW - 8.0, 38.0);
    self.manualButton.frame = CGRectMake(w - pad - btnW, ly, btnW, 38.0);
    ly += 50.0;

    self.tableView.frame = CGRectMake(0, ly, w, MAX(120.0, contentFrame.size.height - ly));

    // Layout OTG panel
    CGFloat oy = 4.0;
    CGFloat cw = w - pad * 2;
    self.otgIntroLabel.frame = CGRectMake(pad, oy, cw, 58.0);
    oy += 66.0;

    self.otgUrlField.frame = CGRectMake(pad, oy, cw, 40.0);
    oy += 50.0;

    self.otgPasscodeField.frame = CGRectMake(pad, oy, cw, 40.0);
    oy += 54.0;

    self.otgConnectButton.frame = CGRectMake(pad, oy, cw, 44.0);
    oy += 54.0;

    self.otgOpenWebButton.frame = CGRectMake(pad, oy, cw, 38.0);
    oy += 50.0;

    self.otgStatusLabel.frame = CGRectMake(pad, oy, cw, 64.0);
    oy += 78.0;

    self.otgScrollView.contentSize = CGSizeMake(w, oy);
}

- (void)onModeChanged {
    BOOL otg = (self.modeSegment.selectedSegmentIndex == 1);
    self.lanContainer.hidden = otg;
    self.otgScrollView.hidden = !otg;
    [self.view endEditing:YES];
}

- (BOOL)textFieldShouldReturn:(UITextField *)textField {
    [textField resignFirstResponder];
    if (textField == self.manualField) {
        [self connectManual];
    } else if (textField == self.otgUrlField || textField == self.otgPasscodeField) {
        [self connectOtg];
    }
    return YES;
}

- (void)connectOtg {
    [self.view endEditing:YES];
    if (self.otgConnecting) return;

    NSString *urlInput = self.otgUrlField.text ?: @"";
    NSString *passcode = self.otgPasscodeField.text ?: @"";
    self.otgConnecting = YES;
    self.otgConnectButton.enabled = NO;
    self.otgStatusLabel.textColor = [UIColor colorWithWhite:0.70 alpha:1.0];
    self.otgStatusLabel.text = @"Authenticating over OTG Anywhere...";

    __weak typeof(self) weakSelf = self;
    [DWDeckClient connectOtgWithUrlInput:urlInput passcode:passcode completion:^(DWHost *host, NSError *error) {
        weakSelf.otgConnecting = NO;
        weakSelf.otgConnectButton.enabled = YES;
        if (error || !host) {
            weakSelf.otgStatusLabel.textColor = [UIColor colorWithRed:0.99 green:0.65 blue:0.65 alpha:1.0];
            weakSelf.otgStatusLabel.text = [NSString stringWithFormat:@"OTG Error: %@", error.localizedDescription ?: @"Unable to connect."];
            [weakSelf showAlert:@"OTG Connection Failed" message:error.localizedDescription ?: @"Unable to connect."];
            return;
        }
        [[NSUserDefaults standardUserDefaults] setObject:host.baseUrl forKey:DWLastOtgUrlDefaultsKey];
        [[NSUserDefaults standardUserDefaults] synchronize];
        weakSelf.otgPasscodeField.text = @"";
        weakSelf.otgStatusLabel.textColor = [UIColor colorWithRed:0.20 green:0.83 blue:0.60 alpha:1.0];
        weakSelf.otgStatusLabel.text = [NSString stringWithFormat:@"Connected to %@", host.friendlyName];
        [weakSelf openHost:host];
    }];
}

- (void)openOtgWeb {
    [self.view endEditing:YES];
    NSString *base = [DWDeckClient normalizeOtgBaseUrl:self.otgUrlField.text];
    if (base.length == 0) {
        [self showAlert:@"Enter OTG URL" message:@"Enter your DeckWrite OTG HTTPS / Tunnel URL first."];
        return;
    }
    NSURL *url = [NSURL URLWithString:[base stringByAppendingString:@"/otg"]];
    if (!url) return;
    UIApplication *app = [UIApplication sharedApplication];
    if ([app respondsToSelector:@selector(openURL:options:completionHandler:)]) {
        [app openURL:url options:@{} completionHandler:nil];
    } else {
        #pragma clang diagnostic push
        #pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [app openURL:url];
        #pragma clang diagnostic pop
    }
}

- (void)startScan {
    if (self.scanning) return;
    self.scanning = YES;
    self.scanButton.enabled = NO;
    [self.hosts removeAllObjects];
    [self.tableView reloadData];
    self.statusLabel.text = @"Scanning network via UPnP SSDP & LAN probe...";

    __weak typeof(self) weakSelf = self;
    [DWSsdpScanner scanNetworkWithFoundBlock:^(DWHost *host) {
        [weakSelf addOrReplaceHost:host];
        weakSelf.statusLabel.text = [NSString stringWithFormat:@"Found %lu DeckWrite computer(s)...", (unsigned long)weakSelf.hosts.count];
    } doneBlock:^(NSArray *hosts, NSString *note) {
        weakSelf.scanning = NO;
        weakSelf.scanButton.enabled = YES;
        weakSelf.statusLabel.text = note;
    }];
}

- (void)connectManual {
    [self.manualField resignFirstResponder];
    NSString *input = self.manualField.text ?: @"";
    if ([input stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].length == 0) {
        [self showAlert:@"Enter IP" message:@"Enter the computer's IP:3000 address first."];
        return;
    }
    self.statusLabel.text = [NSString stringWithFormat:@"Probing %@...", input];
    __weak typeof(self) weakSelf = self;
    [DWSsdpScanner probeManualInput:input completion:^(DWHost *host) {
        if (host) {
            [weakSelf addOrReplaceHost:host];
            [weakSelf openHost:host];
        } else {
            weakSelf.statusLabel.text = @"Host unreachable.";
            [weakSelf showAlert:@"Not Found" message:@"Could not reach DeckWrite at that address."];
        }
    }];
}

- (void)addOrReplaceHost:(DWHost *)host {
    for (NSUInteger i = 0; i < self.hosts.count; i++) {
        DWHost *existing = self.hosts[i];
        if ([existing.baseUrl isEqualToString:host.baseUrl]) {
            self.hosts[i] = host;
            [self.tableView reloadData];
            return;
        }
    }
    [self.hosts addObject:host];
    [self.tableView reloadData];
}

- (void)openHost:(DWHost *)host {
    DWDeckViewController *vc = [[DWDeckViewController alloc] initWithHost:host];
    [self.navigationController pushViewController:vc animated:YES];
}

- (void)showAlert:(NSString *)title message:(NSString *)message {
    UIAlertController *ac = [UIAlertController alertControllerWithTitle:title message:message preferredStyle:UIAlertControllerStyleAlert];
    [ac addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:nil]];
    [self presentViewController:ac animated:YES completion:nil];
}

#pragma mark - UITableViewDataSource

- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section {
    return (NSInteger)self.hosts.count;
}

- (CGFloat)tableView:(UITableView *)tableView heightForRowAtIndexPath:(NSIndexPath *)indexPath {
    return 66.0;
}

- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)indexPath {
    static NSString *cellId = @"HostCell";
    UITableViewCell *cell = [tableView dequeueReusableCellWithIdentifier:cellId];
    if (!cell) {
        cell = [[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:cellId];
        cell.backgroundColor = [UIColor colorWithRed:0.071 green:0.082 blue:0.106 alpha:1.0];
        cell.textLabel.textColor = [UIColor whiteColor];
        cell.textLabel.font = [UIFont boldSystemFontOfSize:15.0];
        cell.detailTextLabel.textColor = [UIColor colorWithRed:0.20 green:0.83 blue:0.60 alpha:1.0];
        cell.detailTextLabel.font = [UIFont systemFontOfSize:12.0];
        cell.accessoryType = UITableViewCellAccessoryDisclosureIndicator;
    }
    DWHost *host = self.hosts[(NSUInteger)indexPath.row];
    cell.textLabel.text = host.friendlyName;
    cell.detailTextLabel.text = [NSString stringWithFormat:@"%@  •  %@", host.baseUrl, host.discoverySource];
    return cell;
}

- (void)tableView:(UITableView *)tableView didSelectRowAtIndexPath:(NSIndexPath *)indexPath {
    [tableView deselectRowAtIndexPath:indexPath animated:YES];
    DWHost *host = self.hosts[(NSUInteger)indexPath.row];
    [self openHost:host];
}

@end
