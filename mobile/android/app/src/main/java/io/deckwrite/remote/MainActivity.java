package io.deckwrite.remote;

import android.app.Activity;
import android.content.Intent;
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

    private final List<DeckHost> hosts = new ArrayList<DeckHost>();
    private HostAdapter adapter;
    private TextView txtScanStatus;
    private Button btnScan;
    private EditText edtManualHost;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean scanning = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        txtScanStatus = (TextView) findViewById(R.id.txtScanStatus);
        btnScan = (Button) findViewById(R.id.btnScan);
        edtManualHost = (EditText) findViewById(R.id.edtManualHost);
        Button btnConnectManual = (Button) findViewById(R.id.btnConnectManual);
        ListView listHosts = (ListView) findViewById(R.id.listHosts);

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

        startScan();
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
