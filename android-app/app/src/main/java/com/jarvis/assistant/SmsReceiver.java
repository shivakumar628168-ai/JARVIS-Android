package com.jarvis.assistant;

import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.util.Log;
import android.net.Uri;

public final class SmsReceiver extends BroadcastReceiver {

    private static final String TAG = "JARVIS_SMS";

    @Override
    public void onReceive(Context context, Intent intent) {

        if (intent == null ||
            !Telephony.Sms.Intents.SMS_DELIVER_ACTION.equals(
                intent.getAction()
            )) {
            return;
        }

        SmsMessage[] messages =
            Telephony.Sms.Intents.getMessagesFromIntent(intent);

        if (messages == null || messages.length == 0) return;

        StringBuilder body = new StringBuilder();
        String address = null;
        long date = System.currentTimeMillis();

        for (SmsMessage message : messages) {
            if (message == null) continue;

            if (address == null) {
                address = message.getOriginatingAddress();
                date = message.getTimestampMillis();
            }

            String part = message.getMessageBody();
            if (part != null) body.append(part);
        }

        if (address == null || body.length() == 0) return;

        ContentValues values = new ContentValues();
        values.put(Telephony.Sms.ADDRESS, address);
        values.put(Telephony.Sms.BODY, body.toString());
        values.put(Telephony.Sms.DATE, date);
        values.put(Telephony.Sms.READ, 0);
        values.put(Telephony.Sms.SEEN, 0);
        values.put(
            Telephony.Sms.TYPE,
            Telephony.Sms.MESSAGE_TYPE_INBOX
        );

        try {
            Uri saved = context.getContentResolver().insert(
                Telephony.Sms.Inbox.CONTENT_URI,
                values
            );

            if (saved == null) {
                Log.e(TAG, "Android SMS inbox did not accept the message.");
                return;
            }

            new SmsDatabase(context).insertIncoming(
                address,
                body.toString(),
                date
            );

            Log.i(TAG, "Incoming SMS saved: " + saved);

        } catch (SecurityException e) {
            Log.e(TAG, "SMS inbox access denied. Is JARVIS the default SMS app?", e);
        } catch (RuntimeException e) {
            Log.e(TAG, "Could not save incoming SMS.", e);
        }
    }
}
