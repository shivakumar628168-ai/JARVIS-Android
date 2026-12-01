package com.jarvis.assistant;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.os.Build;
import android.os.Bundle;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import java.util.List;
import java.util.Set;
import java.util.HashSet;

public class DeviceAccessibilityService extends AccessibilityService {

    public static volatile DeviceAccessibilityService instance;

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // No background collection of screen content.
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public void onDestroy() {
        if (instance == this) {
            instance = null;
        }
        super.onDestroy();
    }

    public boolean clickNodeByText(String targetText) {
        if (targetText == null || targetText.trim().isEmpty()) {
            return false;
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;

        List<AccessibilityNodeInfo> matches =
            root.findAccessibilityNodeInfosByText(targetText.trim());

        if (matches == null || matches.isEmpty()) return false;

        AccessibilityNodeInfo uniqueTarget = null;

        for (AccessibilityNodeInfo node : matches) {
            if (node == null || !node.isVisibleToUser()) continue;

            CharSequence text = node.getText();
            CharSequence description = node.getContentDescription();

            boolean exactText = text != null
                && targetText.trim().equalsIgnoreCase(text.toString().trim());

            boolean exactDescription = description != null
                && targetText.trim().equalsIgnoreCase(description.toString().trim());

            if (!exactText && !exactDescription) continue;

            AccessibilityNodeInfo clickable = node;
            while (clickable != null && !clickable.isClickable()) {
                clickable = clickable.getParent();
            }

            if (clickable == null || !clickable.isVisibleToUser()) continue;

            if (uniqueTarget != null && !uniqueTarget.equals(clickable)) {
                return false;
            }

            uniqueTarget = clickable;
        }

        return uniqueTarget != null
            && uniqueTarget.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }


    // Returns a short, on-demand snapshot of visible, non-editable screen text.
    // Password fields and editable field contents are deliberately excluded.
    public String getScreenTextSnapshot(int maxChars) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return "";

        int limit = Math.max(100, Math.min(maxChars, 3000));
        StringBuilder output = new StringBuilder();
        Set<String> seen = new HashSet<>();

        appendVisibleText(root, output, seen, limit, 0);
        return output.toString().trim();
    }

    private void appendVisibleText(
        AccessibilityNodeInfo node,
        StringBuilder output,
        Set<String> seen,
        int limit,
        int depth
    ) {
        if (node == null || depth > 30 || output.length() >= limit) return;
        if (!node.isVisibleToUser()) return;

        if (!node.isPassword() && !node.isEditable()) {
            addSnapshotText(node.getText(), output, seen, limit);
            addSnapshotText(node.getContentDescription(), output, seen, limit);
        }

        for (int i = 0; i < node.getChildCount() && output.length() < limit; i++) {
            appendVisibleText(node.getChild(i), output, seen, limit, depth + 1);
        }
    }

    private void addSnapshotText(
        CharSequence value,
        StringBuilder output,
        Set<String> seen,
        int limit
    ) {
        if (value == null) return;

        String text = value.toString().trim();
        if (text.isEmpty() || !seen.add(text)) return;

        int remaining = limit - output.length();
        if (remaining <= 0) return;

        if (text.length() > remaining) {
            text = text.substring(0, remaining);
        }

        if (output.length() > 0) output.append('\n');
        output.append(text);
    }

    // Types only into the currently focused editable field.
    public boolean setTextInFocusedField(String value) {
        if (value == null) return false;

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;

        AccessibilityNodeInfo focused =
            root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);

        if (focused == null || !focused.isEditable() || focused.isPassword()) {
            return false;
        }

        Bundle arguments = new Bundle();
        arguments.putCharSequence(
            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
            value
        );

        return focused.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            arguments
        );
    }

    // Types only when exactly one editable field matches the supplied hint.
    public boolean setTextByHint(String targetHint, String value) {
        if (targetHint == null || targetHint.trim().isEmpty() || value == null) {
            return false;
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;

        List<AccessibilityNodeInfo> matches = new java.util.ArrayList<>();
        findEditableMatches(root, targetHint.trim(), matches, 0);

        if (matches.size() != 1) return false;

        AccessibilityNodeInfo target = matches.get(0);
        Bundle arguments = new Bundle();
        arguments.putCharSequence(
            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
            value
        );

        return target.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            arguments
        );
    }

    private void findEditableMatches(
        AccessibilityNodeInfo node,
        String targetHint,
        List<AccessibilityNodeInfo> matches,
        int depth
    ) {
        if (node == null || depth > 30 || matches.size() > 1) return;
        if (!node.isVisibleToUser()) return;

        if (node.isEditable() && !node.isPassword()) {
            boolean match = false;

            CharSequence description = node.getContentDescription();
            if (description != null &&
                targetHint.equalsIgnoreCase(description.toString().trim())) {
                match = true;
            }

            if (Build.VERSION.SDK_INT >= 26) {
                CharSequence hint = node.getHintText();
                if (hint != null &&
                    targetHint.equalsIgnoreCase(hint.toString().trim())) {
                    match = true;
                }
            }

            String viewId = node.getViewIdResourceName();
            if (viewId != null &&
                targetHint.equalsIgnoreCase(viewId)) {
                match = true;
            }

            if (match) matches.add(node);
        }

        for (int i = 0; i < node.getChildCount() && matches.size() <= 1; i++) {
            findEditableMatches(node.getChild(i), targetHint, matches, depth + 1);
        }
    }

    public boolean scrollDown() {
        return performScroll(true);
    }

    public boolean scrollUp() {
        return performScroll(false);
    }

    private boolean performScroll(boolean down) {
        AccessibilityNodeInfo root = getRootInActiveWindow();

        if (root != null) {
            if (scrollNode(root, down)) return true;
        }

        if (Build.VERSION.SDK_INT < 24) return false;

        android.util.DisplayMetrics metrics =
            getResources().getDisplayMetrics();

        float x = metrics.widthPixels / 2f;
        float startY = down
            ? metrics.heightPixels * 0.75f
            : metrics.heightPixels * 0.25f;
        float endY = down
            ? metrics.heightPixels * 0.25f
            : metrics.heightPixels * 0.75f;

        Path path = new Path();
        path.moveTo(x, startY);
        path.lineTo(x, endY);

        GestureDescription gesture =
            new GestureDescription.Builder()
                .addStroke(
                    new GestureDescription.StrokeDescription(
                        path, 0, 300))
                .build();

        return dispatchGesture(gesture, null, null);
    }

    private boolean scrollNode(
        AccessibilityNodeInfo node, boolean down) {

        if (node.isScrollable()) {
            int action = down
                ? AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                : AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD;

            if (node.performAction(action)) return true;
        }

        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);

            if (child != null && scrollNode(child, down)) {
                return true;
            }
        }

        return false;
    }
}
