#import "DWScannerViewController.h"
#import "DWDeckViewController.h"
#import "DWHost.h"
#import "DWSsdpScanner.h"

@interface DWScannerViewController () <UITableViewDataSource, UITableViewDelegate, UITextFieldDelegate>
@property (nonatomic, strong) NSMutableArray *hosts;
@property (nonatomic, strong) UILabel *statusLabel;
@property (nonatomic, strong) UIButton *scanButton;
@property (nonatomic, strong) UITextField *manualField;
@property (nonatomic, strong) UIButton *manualButton;
@property (nonatomic, strong) UITableView *tableView;
@property (nonatomic, assign) BOOL scanning;
@end

@implementation DWScannerViewController

- (void)viewDidLoad {
    [super viewDidLoad];
    self.title = @"DeckWrite Remote";
    self.view.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];
    self.hosts = [NSMutableArray array];

    self.statusLabel = [[UILabel alloc] init];
    self.statusLabel.textColor = [UIColor colorWithWhite:0.70 alpha:1.0];
    self.statusLabel.font = [UIFont systemFontOfSize:13.0];
    self.statusLabel.numberOfLines = 2;
    self.statusLabel.text = @"Ready to scan LAN via UPnP SSDP & HTTP...";
    [self.view addSubview:self.statusLabel];

    self.scanButton = [UIButton buttonWithType:UIButtonTypeSystem];
    self.scanButton.backgroundColor = [UIColor colorWithRed:0.86 green:0.15 blue:0.15 alpha:1.0];
    [self.scanButton setTitle:@"Scan Network (UPnP + LAN)" forState:UIControlStateNormal];
    [self.scanButton setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    self.scanButton.titleLabel.font = [UIFont boldSystemFontOfSize:15.0];
    self.scanButton.layer.cornerRadius = 8.0;
    [self.scanButton addTarget:self action:@selector(startScan) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:self.scanButton];

    self.manualField = [[UITextField alloc] init];
    self.manualField.backgroundColor = [UIColor colorWithRed:0.071 green:0.082 blue:0.106 alpha:1.0];
    self.manualField.textColor = [UIColor whiteColor];
    self.manualField.font = [UIFont systemFontOfSize:13.0];
    self.manualField.attributedPlaceholder = [[NSAttributedString alloc]
        initWithString:@"Manual IP:3000 (e.g. 192.168.1.50:3000)"
            attributes:@{ NSForegroundColorAttributeName: [UIColor colorWithWhite:0.45 alpha:1.0] }];
    self.manualField.layer.cornerRadius = 6.0;
    self.manualField.layer.borderColor = [UIColor colorWithWhite:0.18 alpha:1.0].CGColor;
    self.manualField.layer.borderWidth = 1.0;
    self.manualField.keyboardType = UIKeyboardTypeURL;
    self.manualField.autocapitalizationType = UITextAutocapitalizationTypeNone;
    self.manualField.autocorrectionType = UITextAutocorrectionTypeNo;
    self.manualField.leftView = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 8, 10)];
    self.manualField.leftViewMode = UITextFieldViewModeAlways;
    self.manualField.delegate = self;
    [self.view addSubview:self.manualField];

    self.manualButton = [UIButton buttonWithType:UIButtonTypeSystem];
    self.manualButton.backgroundColor = [UIColor colorWithRed:0.12 green:0.14 blue:0.19 alpha:1.0];
    [self.manualButton setTitle:@"Connect" forState:UIControlStateNormal];
    [self.manualButton setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    self.manualButton.titleLabel.font = [UIFont boldSystemFontOfSize:13.0];
    self.manualButton.layer.cornerRadius = 6.0;
    [self.manualButton addTarget:self action:@selector(connectManual) forControlEvents:UIControlEventTouchUpInside];
    [self.view addSubview:self.manualButton];

    self.tableView = [[UITableView alloc] initWithFrame:CGRectZero style:UITableViewStylePlain];
    self.tableView.backgroundColor = [UIColor colorWithRed:0.043 green:0.051 blue:0.063 alpha:1.0];
    self.tableView.separatorColor = [UIColor colorWithWhite:0.16 alpha:1.0];
    self.tableView.dataSource = self;
    self.tableView.delegate = self;
    [self.view addSubview:self.tableView];

    [self startScan];
}

- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGFloat w = self.view.bounds.size.width;
    CGFloat h = self.view.bounds.size.height;
    CGFloat pad = 14.0;
    CGFloat y = 12.0;

    self.statusLabel.frame = CGRectMake(pad, y, w - pad * 2, 36.0);
    y += 42.0;

    self.scanButton.frame = CGRectMake(pad, y, w - pad * 2, 42.0);
    y += 52.0;

    CGFloat btnW = 86.0;
    self.manualField.frame = CGRectMake(pad, y, w - pad * 2 - btnW - 8.0, 38.0);
    self.manualButton.frame = CGRectMake(w - pad - btnW, y, btnW, 38.0);
    y += 50.0;

    self.tableView.frame = CGRectMake(0, y, w, MAX(120.0, h - y));
}

- (BOOL)textFieldShouldReturn:(UITextField *)textField {
    [textField resignFirstResponder];
    [self connectManual];
    return YES;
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
