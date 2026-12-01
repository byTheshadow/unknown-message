package com.bytheshadow.unknownmessage;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.webkit.WebViewAssetLoader;

import java.io.OutputStream;

/**
 * 未读信号 · UNKNOWN-MESSAGE —— Android 壳。
 *
 * 网页资产全部打进 assets，用 WebViewAssetLoader 以 https://appassets... 提供：
 * 安全上下文成立（localStorage 正常），而且不需要任何网络，所以清单里不声明 INTERNET。
 * Service Worker 在壳里不注册（见 js/pwa.js），避免升级后继续吃旧缓存。
 *
 * 壳只补两件 WebView 默认做不到的事：
 *   1. 「下载长图」——页面里是一个 <a download href="data:image/png;base64,...">，
 *      WebView 既不认 download 属性，也不认 data: 导航；这里改成点一下就走系统「保存到」。
 *   2. 返回键——提问箱/设置页可见时先回首页，已经在首页才退出。
 */
public class MainActivity extends Activity {

    static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/index.html";
    private static final String PAPER = "#f2f2ef";

    private static final int REQ_SAVE = 11;

    /** 把「下载长图」的 data: URL 转交给原生保存。只挂一次。 */
    private static final String EXPORT_HOOK =
            "(function(){"
            + "if(window.__umExportHook)return;window.__umExportHook=1;"
            + "document.addEventListener('click',function(e){"
            + "var t=e.target;var a=(t&&t.closest)?t.closest('#downloadButton'):null;"
            + "if(!a)return;"
            + "var h=a.getAttribute('href')||'';var i=h.indexOf('base64,');"
            + "if(i<0)return;"
            + "e.preventDefault();e.stopPropagation();"
            + "try{UnknownMessageAndroid.saveImage('unknown-message-record.png','image/png',h.slice(i+7));}"
            + "catch(err){}"
            + "},true);"
            + "})();";

    /** 返回键：先把子页面收回首页，返回 false 表示已经在首页。 */
    private static final String BACK_HOOK =
            "(function(){"
            + "var q=document.getElementById('questionPage');"
            + "if(q&&!q.classList.contains('is-hidden')){"
            + "var b=document.getElementById('btnQuestionBack');if(b){b.click();return true;}}"
            + "var s=document.getElementById('settingsPage');"
            + "if(s&&!s.classList.contains('is-hidden')){"
            + "var c=document.getElementById('btnSettingsBack');if(c){c.click();return true;}}"
            + "return false;"
            + "})()";

    private WebView web;
    private String pendingName;
    private byte[] pendingBytes;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor(PAPER));
        setContentView(web);
        applySystemBars();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSaveFormData(false);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                /* 只认自己的资产域名；外链一律不跳 */
                return !HOST.equals(request.getUrl().getHost());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(EXPORT_HOOK, null);
            }
        });

        web.addJavascriptInterface(new Bridge(), "UnknownMessageAndroid");

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        web.loadUrl(START_URL);
    }

    /** 页面只调一个方法：把 base64 的 PNG 交给系统「保存到」。
     *  类必须是 public：addJavascriptInterface 靠反射找方法，非公开类在部分 ROM 上会找不到。 */
    public class Bridge {
        @JavascriptInterface
        public void saveImage(final String name, final String mime, final String base64) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pendingName = safeName(name);
                    try {
                        pendingBytes = Base64.decode(base64, Base64.DEFAULT);
                    } catch (Exception e) {
                        pendingBytes = null;
                        toast("保存失败：图片数据无法解码");
                        return;
                    }

                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    save.addCategory(Intent.CATEGORY_OPENABLE);
                    save.setType(mime == null || mime.length() == 0 ? "image/png" : mime);
                    save.putExtra(Intent.EXTRA_TITLE, pendingName);
                    try {
                        startActivityForResult(save, REQ_SAVE);
                    } catch (Exception e) {
                        pendingBytes = null;
                        toast("这台设备没有「保存到」对话框");
                    }
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (requestCode != REQ_SAVE) return;

        if (resultCode != RESULT_OK || data == null || data.getData() == null || pendingBytes == null) {
            pendingBytes = null;
            return;
        }
        try {
            OutputStream os = getContentResolver().openOutputStream(data.getData());
            if (os == null) throw new Exception("无法打开输出流");
            os.write(pendingBytes);
            os.close();
            toast("已保存 " + pendingName);
        } catch (Exception e) {
            toast("保存失败：" + e.getMessage());
        } finally {
            pendingBytes = null;
        }
    }

    private static String safeName(String name) {
        if (name == null || name.length() == 0) return "unknown-message-record.png";
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private void toast(final String msg) {
        try {
            Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onBackPressed() {
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript(BACK_HOOK, new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (!"true".equals(value)) {
                    finish();
                }
            }
        });
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    /** 页面永远是纸面浅色，所以状态栏/导航栏固定纸面 + 深色图标。 */
    private void applySystemBars() {
        Window w = getWindow();
        int paper = Color.parseColor(PAPER);
        w.setStatusBarColor(paper);
        w.setNavigationBarColor(paper);

        View decor = w.getDecorView();
        int flags = decor.getSystemUiVisibility();
        flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        decor.setSystemUiVisibility(flags);
    }
}
