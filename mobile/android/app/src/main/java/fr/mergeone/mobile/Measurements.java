package fr.mergeone.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.os.Build;
import android.os.PersistableBundle;
import android.text.InputType;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Temporary scratchpad. Only an explicit copy transfers a value out of the app. */
final class Measurements {
    private final Activity activity;
    private final View panel;
    private final View workspace;
    private final EditText length;
    private final TextView total;
    private final Button copy;
    private final View error;
    private final LinearLayout segments;
    private final View erase;
    private final Runnable onChange;
    private final Lengths draft;

    Measurements(Activity activity, Runnable onChange) {
        this.activity = activity;
        this.onChange = onChange;
        draft = ((MergeOneApp) activity.getApplication()).draft;
        panel = activity.findViewById(R.id.measurements);
        workspace = activity.findViewById(R.id.workspace);
        length = panel.findViewById(R.id.length);
        total = panel.findViewById(R.id.total);
        copy = panel.findViewById(R.id.copy);
        error = panel.findViewById(R.id.error);
        segments = panel.findViewById(R.id.segments);
        erase = panel.findViewById(R.id.erase);

        // Ask for a numeric keypad without letting a locale-specific input filter
        // silently turn pasted "2,45" into "245". Validate the entire input on add.
        length.setInputType(InputType.TYPE_CLASS_TEXT);
        length.setRawInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        length.setOnEditorActionListener((field, action, event) -> {
            if (action != EditorInfo.IME_ACTION_DONE) return false;
            add();
            return true;
        });
        panel.findViewById(R.id.add).setOnClickListener(v -> add());
        panel.findViewById(R.id.close).setOnClickListener(v -> show(false));
        copy.setOnClickListener(v -> copyTotal());
        erase.setOnClickListener(v -> new AlertDialog.Builder(activity)
            .setTitle(R.string.confirm_erase)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.erase_action, (dialog, button) -> {
                draft.clear();
                length.setText("");
                error.setVisibility(View.GONE);
                refresh();
            }).show());
        refresh();
    }

    void resize() {
        View content = panel.findViewById(R.id.readings);
        int gutter = activity.getResources().getDimensionPixelSize(R.dimen.gutter);
        content.setPadding(gutter, content.getPaddingTop(), gutter, content.getPaddingBottom());
    }

    boolean visible() {
        return panel.getVisibility() == View.VISIBLE;
    }

    void show(boolean open) {
        hideKeyboard();
        workspace.setVisibility(open ? View.GONE : View.VISIBLE);
        panel.setVisibility(open ? View.VISIBLE : View.GONE);
        onChange.run();
    }

    private void hideKeyboard() {
        activity.getSystemService(InputMethodManager.class)
            .hideSoftInputFromWindow(panel.getWindowToken(), 0);
    }

    private void add() {
        if (!draft.add(length.getText().toString())) {
            error.setVisibility(View.VISIBLE);
            return;
        }
        error.setVisibility(View.GONE);
        length.setText("");
        refresh();
    }

    private void copyTotal() {
        ClipData data = ClipData.newPlainText(activity.getString(R.string.total), draft.total());
        if (Build.VERSION.SDK_INT >= 33) {
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
            data.getDescription().setExtras(extras);
        }
        activity.getSystemService(ClipboardManager.class).setPrimaryClip(data);
        copy.setText(R.string.copied);
        hideKeyboard();
    }

    private void refresh() {
        total.setText(activity.getString(R.string.metres, draft.total()));
        copy.setText(R.string.copy);
        copy.setEnabled(draft.size() > 0);
        copy.setAlpha(copy.isEnabled() ? 1f : .65f);
        erase.setVisibility(draft.size() > 0 ? View.VISIBLE : View.GONE);
        segments.removeAllViews();
        for (int i = 0; i < draft.size(); i++) {
            final int index = i;
            View row = activity.getLayoutInflater().inflate(R.layout.segment, segments, false);
            TextView number = row.findViewById(R.id.number);
            number.setText(activity.getString(R.string.segment, i + 1));
            TextView value = row.findViewById(R.id.value);
            value.setText(activity.getString(R.string.metres, draft.at(i)));
            View remove = row.findViewById(R.id.remove);
            remove.setContentDescription(activity.getString(R.string.remove, i + 1));
            remove.setOnClickListener(v -> {
                draft.remove(index);
                refresh();
            });
            segments.addView(row);
        }
    }
}
