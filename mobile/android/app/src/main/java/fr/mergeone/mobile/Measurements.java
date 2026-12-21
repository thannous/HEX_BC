package fr.mergeone.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.PersistableBundle;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Temporary reading. Only an explicit copy transfers a value out of the app, and it follows no page by itself. */
final class Measurements {
    private final Activity activity;
    private final View panel;
    private final View workspace;
    private final EditText length;
    private final TextView total;
    private final TextView heading;
    private final TextView origin;
    private final View pending;
    private final Button copy;
    private final View error;
    private final LinearLayout segments;
    private final View erase;
    private final Runnable onChange;
    private final Reading reading;
    private final Lengths draft;
    private Origin shown = Origin.FREE;
    /** The text typed was refused as a length, and has not changed since. */
    private boolean refused;

    Measurements(Activity activity, Runnable onChange) {
        this.activity = activity;
        this.onChange = onChange;
        reading = ((MergeOneApp) activity.getApplication()).reading;
        draft = reading.lengths;
        panel = activity.findViewById(R.id.measurements);
        workspace = activity.findViewById(R.id.workspace);
        length = panel.findViewById(R.id.length);
        total = panel.findViewById(R.id.total);
        heading = panel.findViewById(R.id.heading_total);
        origin = panel.findViewById(R.id.origin);
        pending = panel.findViewById(R.id.pending);
        copy = panel.findViewById(R.id.copy);
        error = panel.findViewById(R.id.error);
        segments = panel.findViewById(R.id.segments);
        erase = panel.findViewById(R.id.erase);

        // Ask for a numeric keypad without letting a locale-specific input filter
        // silently turn pasted "2,45" into "245". Validate the entire input on add.
        length.setInputType(InputType.TYPE_CLASS_TEXT);
        length.setRawInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        length.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                String typed = s.toString();
                // A keyboard that closes reports the text again, unchanged: a refusal stands until it changes.
                if (!typed.equals(draft.pending)) refused = false;
                draft.pending = typed;
                hint();
                copy.setText(R.string.copy);
            }
        });
        length.setText(draft.pending);
        length.setSelection(length.length());
        length.setOnEditorActionListener((field, action, event) -> {
            boolean enter = event != null && (event.getKeyCode() == KeyEvent.KEYCODE_ENTER
                || event.getKeyCode() == KeyEvent.KEYCODE_NUMPAD_ENTER);
            if (action != EditorInfo.IME_ACTION_DONE && !enter) return false;
            // Hardware Enter sends down and up, while the IME can send a separate action.
            if (event != null && (event.getAction() != KeyEvent.ACTION_DOWN || event.getRepeatCount() > 0)) {
                return true;
            }
            if (!draft.pending.isEmpty()) add();
            return true;
        });
        panel.findViewById(R.id.add).setOnClickListener(v -> add());
        panel.findViewById(R.id.close).setOnClickListener(v -> close());
        copy.setOnClickListener(v -> copyTotal());
        erase.setOnClickListener(v -> ask(new AlertDialog.Builder(activity)
            .setTitle(R.string.confirm_erase)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.erase_action, (dialog, button) -> restart()), AlertDialog.BUTTON_POSITIVE));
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

    /** Opens the reading from the page shown. One started elsewhere is never taken over without a choice. */
    void open(Origin page) {
        shown = page;
        Reading.Opening opening = reading.open(page);
        if (opening == Reading.Opening.READY) {
            show(true);
            return;
        }
        String kept = draft.size() == 0 ? activity.getString(R.string.pending_only)
            : activity.getString(R.string.metres, draft.total());
        String from = opening == Reading.Opening.ELSEWHERE ? kept + " · " + place() : kept;
        ask(new AlertDialog.Builder(activity)
            .setTitle(opening == Reading.Opening.ELSEWHERE ? R.string.elsewhere_title : R.string.earlier_title)
            .setMessage(activity.getString(R.string.reading_kept, from))
            .setNeutralButton(R.string.cancel, null)
            .setNegativeButton(R.string.new_reading, (dialog, button) -> {
                restart();
                show(true);
            })
            .setPositiveButton(R.string.resume_reading, (dialog, button) -> {
                reading.keep(page);
                show(true);
            }), AlertDialog.BUTTON_NEGATIVE);
    }

    /** Leaves the reading. A length typed but not added is never added or dropped silently. */
    void close() {
        String typed = draft.pending.trim();
        if (typed.isEmpty()) {
            length.setText("");
            show(false);
            return;
        }
        boolean valid = Lengths.parse(typed) != 0;
        AlertDialog.Builder choice = new AlertDialog.Builder(activity)
            .setTitle(activity.getString(R.string.pending_title, typed))
            .setNeutralButton(valid ? R.string.resume_entry : R.string.fix_entry, null)
            .setNegativeButton(R.string.discard, (dialog, button) -> {
                length.setText("");
                show(false);
            });
        if (valid) choice.setPositiveButton(R.string.add, (dialog, button) -> {
            add();
            show(false);
        });
        else choice.setMessage(R.string.pending_invalid);
        ask(choice, AlertDialog.BUTTON_NEGATIVE);
    }

    /** Shows a choice. `losing`: its button that drops lengths or a typed entry. */
    private void ask(AlertDialog.Builder choice, int losing) {
        choice.show().getButton(losing).setTextColor(activity.getColor(R.color.danger));
    }

    private void hint() {
        error.setVisibility(refused ? View.VISIBLE : View.GONE);
        pending.setVisibility(!refused && !draft.pending.isEmpty() ? View.VISIBLE : View.GONE);
    }

    /** The sign-in page was shown: what names the affaire leaves the screen at once. */
    void signedOut() {
        // The page it was opened from goes with them: erasing the reading afterwards starts a free one.
        shown = Origin.FREE;
        reading.signedOut();
        refresh();
    }

    private void restart() {
        reading.restart(shown);
        refused = false;
        length.setText("");
        hint();
        refresh();
    }

    private String place() {
        Origin from = reading.origin();
        if (from.earlier) return activity.getString(R.string.origin_earlier);
        if (from.affaireId == null) return activity.getString(R.string.origin_free);
        StringBuilder text = new StringBuilder(from.affaire.isEmpty() ? activity.getString(R.string.origin_affaire) : from.affaire);
        if (!from.poste.isEmpty()) text.append(" · ").append(from.poste);
        if (!from.zone.isEmpty()) text.append(" · ").append(from.zone);
        return text.toString();
    }

    private void show(boolean open) {
        hideKeyboard();
        if (open) {
            if (!length.getText().toString().equals(draft.pending)) length.setText(draft.pending);
            length.setSelection(length.length());
            refresh();
        }
        workspace.setVisibility(open ? View.GONE : View.VISIBLE);
        panel.setVisibility(open ? View.VISIBLE : View.GONE);
        onChange.run();
    }

    private void hideKeyboard() {
        activity.getSystemService(InputMethodManager.class)
            .hideSoftInputFromWindow(panel.getWindowToken(), 0);
    }

    private void add() {
        refused = !draft.addPending();
        hint();
        if (refused) {
            hideKeyboard();
            return;
        }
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
        origin.setText(place());
        // Same size as the icon under it (the bar draws the ruler larger), so both lines start together.
        Drawable mark = activity.getDrawable(reading.origin().affaireId == null ? R.drawable.ruler : R.drawable.folder);
        int side = activity.getResources().getDimensionPixelSize(R.dimen.mark);
        mark.setBounds(0, 0, side, side);
        origin.setCompoundDrawablesRelative(mark, null, null, null);
        heading.setText(draft.size() == 0 ? activity.getString(R.string.total)
            : activity.getString(R.string.total_last, draft.at(draft.size() - 1)));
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
