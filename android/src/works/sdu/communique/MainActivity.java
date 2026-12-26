package works.sdu.communique;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/**
 * SDU Monthly Communique: opens the FlipCraft reader site full screen.
 * Links to the site stay in the app; every other link opens in the phone's browser.
 */
public class MainActivity extends Activity {

    static final String HOME = "https://flipcraft.onrender.com/";
    // Both addresses stay inside the app, so it keeps working through the move to the firm's own one.
    // On the day of the move, change HOME and build a new version.
    static final String[] HOSTS = {"flipcraft.onrender.com", "communique.sdu.works"};
    static final int NAVY = Color.parseColor("#204262");
    static final int FILE_REQUEST = 41;

    WebView web;
    ProgressBar bar;
    LinearLayout offline;
    TextView wakeNote;
    ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(NAVY);

        web = new WebView(this);
        web.setBackgroundColor(Color.WHITE);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setProgressTintList(android.content.res.ColorStateList.valueOf(Color.parseColor("#9db8d4")));
        root.addView(bar, new FrameLayout.LayoutParams(-1, dp(4), Gravity.TOP));

        wakeNote = new TextView(this);
        wakeNote.setText("Opening the Communique. The first visit of the day can take up to a minute.");
        wakeNote.setTextColor(Color.WHITE);
        wakeNote.setBackgroundColor(NAVY);
        wakeNote.setGravity(Gravity.CENTER);
        wakeNote.setPadding(dp(16), dp(10), dp(16), dp(10));
        wakeNote.setVisibility(View.GONE);
        root.addView(wakeNote, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));

        offline = buildOfflineView();
        offline.setVisibility(View.GONE);
        root.addView(offline, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);
        setupWebView();

        if (saved != null) {
            web.restoreState(saved);
        } else {
            web.loadUrl(startUrl(getIntent()));
        }
    }

    int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    String startUrl(Intent intent) {
        if (intent != null && intent.getData() != null && isOwnSite(intent.getData())) {
            return intent.getData().toString();
        }
        return HOME;
    }

    static boolean isOwnSite(Uri u) {
        if (u == null || !"https".equals(u.getScheme())) return false;
        for (String h : HOSTS) if (h.equalsIgnoreCase(u.getHost())) return true;
        return false;
    }

    void setupWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " SDUCommuniqueApp/1.0");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            // API 24+ variant (not in the API 23 stubs, still overrides at runtime)
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return handleLink(req.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleLink(Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                bar.setVisibility(View.VISIBLE);
                wakeNote.postDelayed(showWakeNote, 4000);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                bar.setVisibility(View.GONE);
                wakeNote.removeCallbacks(showWakeNote);
                wakeNote.setVisibility(View.GONE);
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    showOffline();
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int p) {
                bar.setProgress(p);
                if (p >= 100) bar.setVisibility(View.GONE);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try {
                    startActivityForResult(params.createIntent(), FILE_REQUEST);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String ua, String cd, String mime, long len) {
                openOutside(Uri.parse(url));
            }
        });
    }

    final Runnable showWakeNote = new Runnable() {
        @Override
        public void run() {
            if (bar.getVisibility() == View.VISIBLE) wakeNote.setVisibility(View.VISIBLE);
        }
    };

    boolean handleLink(Uri u) {
        if (isOwnSite(u)) return false;
        String scheme = u.getScheme() == null ? "" : u.getScheme();
        if ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme)
                || "tel".equals(scheme) || "whatsapp".equals(scheme) || "intent".equals(scheme)
                || "sms".equals(scheme)) {
            openOutside(u);
            return true;
        }
        return true;
    }

    void openOutside(Uri u) {
        try {
            Intent i;
            if ("intent".equals(u.getScheme())) {
                i = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME);
                i.addCategory(Intent.CATEGORY_BROWSABLE);
                i.setComponent(null);
                i.setSelector(null);
            } else {
                i = new Intent(Intent.ACTION_VIEW, u);
            }
            startActivity(i);
        } catch (Exception e) {
            // nothing on the phone can open it; ignore quietly
        }
    }

    LinearLayout buildOfflineView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(NAVY);
        box.setPadding(dp(32), dp(32), dp(32), dp(32));

        TextView title = new TextView(this);
        title.setText("SDU");
        title.setTextColor(Color.WHITE);
        title.setTextSize(48);
        title.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView msg = new TextView(this);
        msg.setText("Could not reach the Communique. Check your internet connection and try again.");
        msg.setTextColor(Color.parseColor("#c9d7e6"));
        msg.setTextSize(16);
        msg.setGravity(Gravity.CENTER);
        msg.setPadding(0, dp(12), 0, dp(24));
        box.addView(msg);

        Button retry = new Button(this);
        retry.setText("Try again");
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                offline.setVisibility(View.GONE);
                String cur = web.getUrl();
                if (cur == null || cur.startsWith("about:") || cur.startsWith("data:")) {
                    web.loadUrl(HOME);
                } else {
                    web.reload();
                }
            }
        });
        box.addView(retry, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    void showOffline() {
        bar.setVisibility(View.GONE);
        wakeNote.setVisibility(View.GONE);
        offline.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null && intent.getData() != null && isOwnSite(intent.getData())) {
            offline.setVisibility(View.GONE);
            web.loadUrl(intent.getData().toString());
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == FILE_REQUEST && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            fileCallback = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    public void onBackPressed() {
        if (offline.getVisibility() == View.VISIBLE) {
            super.onBackPressed();
        } else if (web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
