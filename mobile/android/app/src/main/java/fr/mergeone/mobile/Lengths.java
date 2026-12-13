package fr.mergeone.mobile;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/** Integer millimetres. A draft belongs to this screen, never to an estimate. */
final class Lengths {
    private static final Pattern METRES = Pattern.compile("[0-9]{1,6}(?:[.,][0-9]{1,3})?");
    private final List<Long> values = new ArrayList<>();
    private long total;

    static long parse(String input) {
        String text = input.trim();
        if (!METRES.matcher(text).matches()) return 0;
        String[] parts = text.split("[.,]");
        long whole = Long.parseLong(parts[0]);
        long fraction = parts.length == 1 ? 0 : Long.parseLong((parts[1] + "000").substring(0, 3));
        return whole * 1000 + fraction;
    }

    static String metres(long mm) {
        String fraction = Long.toString(1000 + mm % 1000).substring(1);
        return (mm / 1000) + "," + (fraction.endsWith("0") ? fraction.substring(0, 2) : fraction);
    }

    boolean add(String input) {
        long mm = parse(input);
        if (mm == 0) return false;
        values.add(mm);
        total += mm;
        return true;
    }

    void remove(int index) {
        total -= values.remove(index);
    }

    void clear() {
        values.clear();
        total = 0;
    }

    int size() { return values.size(); }
    String at(int index) { return metres(values.get(index)); }
    String total() { return metres(total); }
}
