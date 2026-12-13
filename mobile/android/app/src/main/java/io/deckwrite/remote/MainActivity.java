package io.deckwrite.remote;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {

    private static final String PREFS_NAME = "deckwrite_remote_prefs";
    private static final String KEY_LAST_OTG_URL = "last_otg_url";

    private final List<DeckHost> hosts = new ArrayList<DeckHost>();
    private HostAdapter adapter;
    private Button btnModeLan;
    private Button btnModeOtg;
    private View layoutLanMode;
    private View layoutOtgMode;
    private TextView txtScanStatus;
    private Button btnScan;
    private EditText edtManualHost;
    private EditText edtOtgUrl;
    private EditText edtOtgPasscode;
    private Button btnConnectOtg;
    private TextView txtOtgStatus;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean scanning = false;
    private boolean otgConnecting = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        btnModeLan = (Button) findViewById(R.id.btnModeLan);
        btnModeOtg = (Button) findViewById(R.id.btnModeOtg);
        layoutLanMode = findViewById(R.id.layoutLanMode);
        layoutOtgMode = findViewById(R.id.layoutOtgMode);

        txtScanStatus = (TextView) findViewById(R.id.txtScanStatus);
        btnScan = (Button) findViewById(R.id.btnScan);
        edtManualHost = (EditText) findViewById(R.id.edtManualHost);
        Button btnConnectManual = (Button) findViewById(R.id.btnConnectManual);
        ListView listHosts = (ListView) findViewById(R.id.listHosts);

        edtOtgUrl = (EditText) findViewById(R.id.edtOtgUrl);
        edtOtgPasscode = (EditText) findViewById(R.id.edtOtgPasscode);
        btnConnectOtg = (Button) findViewById(R.id.btnConnectOtg);
        Button btnOpenOtgWeb = (Button) findViewById(R.id.btnOpenOtgWeb);
        txtOtgStatus = (TextView) findViewById(R.id.txtOtgStatus);

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String savedOtgUrl = prefs.getString(KEY_LAST_OTG_URL, "");
        if (savedOtgUrl != null && !savedOtgUrl.isEmpty()) {
            edtOtgUrl.setText(savedOtgUrl);
        }

        btnModeLan.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                setMode(false);
            }
        });

        btnModeOtg.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                setMode(true);
            }
        });

        adapter = new HostAdapter();
        listHosts.setAdapter(adapter);

        listHosts.setOnItemClickListener(new AdapterView.OnItemClickListener() {
            @Override
            public void onItemClick(AdapterView<?> parent, View view, int position, long id) {
                DeckHost host = hosts.get(position);
                openHost(host);
            }
        });

        btnScan.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startScan();
            }
        });

        btnConnectManual.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final String raw = edtManualHost.getText().toString().trim();
                if (raw.isEmpty()) {
                    Toast.makeText(MainActivity.this, "Enter IP or host:port first", Toast.LENGTH_SHORT).show();
                    return;
                }
                txtScanStatus.setText("Connecting to " + raw + "...");
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        final DeckHost found = UpnpDiscoveryClient.probeManualHost(raw);
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                if (found != null) {
                                    addOrReplaceHost(found);
                                    openHost(found);
                                } else {
                                    txtScanStatus.setText("Unable to reach DeckWrite at " + raw);
                                    Toast.makeText(MainActivity.this, "DeckWrite server not found at " + raw, Toast.LENGTH_SHORT).show();
                                }
                            }
                        });
                    }
                }).start();
            }
        });

        btnConnectOtg.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                connectOtgAnywhere();
            }
        });

        btnOpenOtgWeb.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String raw = edtOtgUrl.getText().toString().trim();
                try {
                    String base = DeckApiClient.normalizeOtgBaseUrl(raw);
                    Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(base + "/otg"));
                    startActivity(browserIntent);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            }
        });

        setMode(false);
        startScan();
    }

    private void setMode(boolean otg) {
        layoutLanMode.setVisibility(otg ? View.GONE : View.VISIBLE);
        layoutOtgMode.setVisibility(otg ? View.VISIBLE : View.GONE);
        if (otg) {
            btnModeOtg.setBackgroundColor(0xFF059669);
            btnModeOtg.setTextColor(0xFFFFFFFF);
            btnModeLan.setBackgroundColor(0xFF1F2430);
            btnModeLan.setTextColor(0xFFCBD5E1);
        } else {
            btnModeLan.setBackgroundColor(0xFFDC2626);
            btnModeLan.setTextColor(0xFFFFFFFF);
            btnModeOtg.setBackgroundColor(0xFF1F2430);
            btnModeOtg.setTextColor(0xFFCBD5E1);
        }
    }

    private void connectOtgAnywhere() {
        if (otgConnecting) return;
        final String urlInput = edtOtgUrl.getText().toString().trim();
        final String passcode = edtOtgPasscode.getText().toString();
        if (urlInput.isEmpty()) {
            Toast.makeText(this, "Enter OTG URL or pairing link first", Toast.LENGTH_SHORT).show();
            return;
        }
        otgConnecting = true;
        btnConnectOtg.setEnabled(false);
        txtOtgStatus.setTextColor(0xFF94A3B8);
        txtOtgStatus.setText("Authenticating over OTG Anywhere...");

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final DeckHost otgHost = DeckApiClient.connectOtg(urlInput, passcode);
                    getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .edit()
                        .putString(KEY_LAST_OTG_URL, otgHost.baseUrl)
                        .apply();
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            otgConnecting = false;
                            btnConnectOtg.setEnabled(true);
                            txtOtgStatus.setTextColor(0xFF34D399);
                            txtOtgStatus.setText("Connected to " + otgHost.friendlyName);
                            edtOtgPasscode.setText("");
                            openHost(otgHost);
                        }
                    });
                } catch (final Exception e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            otgConnecting = false;
                            btnConnectOtg.setEnabled(true);
                            txtOtgStatus.setTextColor(0xFFFCA5A5);
                            txtOtgStatus.setText("OTG Error: " + e.getMessage());
                        }
                    });
                }
            }
        }).start();
    }

    private void startScan() {
        if (scanning) return;
        scanning = true;
        btnScan.setEnabled(false);
        hosts.clear();
        adapter.notifyDataSetChanged();
        txtScanStatus.setText("Scanning LAN via UPnP SSDP & /24 HTTP probe...");

        UpnpDiscoveryClient.scanNetwork(this, new UpnpDiscoveryClient.Callback() {
            @Override
            public void onHostFound(final DeckHost host) {
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        addOrReplaceHost(host);
                        txtScanStatus.setText("Found " + hosts.size() + " DeckWrite server(s)...");
                    }
                });
            }

            @Override
            public void onScanFinished(final List<DeckHost> allHosts, final String note) {
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        scanning = false;
                        btnScan.setEnabled(true);
                        txtScanStatus.setText(note);
                    }
                });
            }
        });
    }

    private void addOrReplaceHost(DeckHost host) {
        for (int i = 0; i < hosts.size(); i++) {
            if (hosts.get(i).baseUrl.equals(host.baseUrl)) {
                hosts.set(i, host);
                adapter.notifyDataSetChanged();
                return;
            }
        }
        hosts.add(host);
        adapter.notifyDataSetChanged();
    }

    private void openHost(DeckHost host) {
        Intent intent = new Intent(MainActivity.this, DeckControlActivity.class);
        intent.putExtra("host", host);
        startActivity(intent);
    }

    private class HostAdapter extends BaseAdapter {
        @Override
        public int getCount() {
            return hosts.size();
        }

        @Override
        public Object getItem(int position) {
            return hosts.get(position);
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            View row = convertView;
            if (row == null) {
                row = LayoutInflater.from(MainActivity.this).inflate(R.layout.item_host, parent, false);
            }
            DeckHost h = hosts.get(position);
            TextView txtName = (TextView) row.findViewById(R.id.txtHostName);
            TextView txtUrl = (TextView) row.findViewById(R.id.txtHostUrl);
            TextView txtMeta = (TextView) row.findViewById(R.id.txtHostMeta);

            txtName.setText(h.friendlyName);
            txtUrl.setText(h.baseUrl);
            txtMeta.setText(h.discoverySource + (h.hostOs != null && !h.hostOs.isEmpty() ? "  •  " + h.hostOs : ""));
            return row;
        }
    }
}
