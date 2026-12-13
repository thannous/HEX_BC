package fr.mergeone.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

/** Only return system-picked content URIs. No storage or camera permission. */
final class DocumentPicker {
    private static final int PICK_DOCUMENT = 68;
    private final Activity activity;
    private ValueCallback<Uri[]> pending;
    private boolean multiple;

    DocumentPicker(Activity activity) {
        this.activity = activity;
    }

    boolean open(ValueCallback<Uri[]> result, FileChooserParams params) {
        if (pending != null || (params.getMode() != FileChooserParams.MODE_OPEN
                && params.getMode() != FileChooserParams.MODE_OPEN_MULTIPLE)) return false;
        multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        String[] types = params.getAcceptTypes();
        if (types.length > 0) {
            boolean valid = true;
            for (String type : types) {
                if (type == null || !type.contains("/") || type.contains(",")) valid = false;
            }
            if (valid) intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
        }
        pending = result;
        try {
            activity.startActivityForResult(intent, PICK_DOCUMENT);
        } catch (ActivityNotFoundException unavailable) {
            cancel();
            Toast.makeText(activity, R.string.no_picker, Toast.LENGTH_LONG).show();
        }
        return true;
    }

    void finish(int requestCode, int resultCode, Intent data) {
        if (requestCode != PICK_DOCUMENT || pending == null) return;
        List<Uri> selected = new ArrayList<>();
        if (resultCode == Activity.RESULT_OK && data != null) {
            ClipData items = data.getClipData();
            if (items == null) accept(selected, data.getData());
            else for (int i = 0; i < items.getItemCount(); i++) {
                accept(selected, items.getItemAt(i).getUri());
                if (!multiple) break;
            }
        }
        ValueCallback<Uri[]> callback = pending;
        pending = null;
        callback.onReceiveValue(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
    }

    private static void accept(List<Uri> selected, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme()) && uri.getAuthority() != null) {
            selected.add(uri);
        }
    }

    void cancel() {
        if (pending != null) pending.onReceiveValue(null);
        pending = null;
    }
}
