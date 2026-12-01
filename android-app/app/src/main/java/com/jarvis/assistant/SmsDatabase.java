package com.jarvis.assistant;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

public final class SmsDatabase extends SQLiteOpenHelper {

    private static final String DATABASE_NAME = "jarvis_sms.db";
    private static final int DATABASE_VERSION = 1;

    public SmsDatabase(Context context) {
        super(context, DATABASE_NAME, null, DATABASE_VERSION);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL(
            "CREATE TABLE messages (" +
            "id INTEGER PRIMARY KEY AUTOINCREMENT," +
            "address TEXT NOT NULL," +
            "body TEXT NOT NULL," +
            "date INTEGER NOT NULL," +
            "type INTEGER NOT NULL)"
        );
    }

    @Override
    public void onUpgrade(
        SQLiteDatabase db,
        int oldVersion,
        int newVersion
    ) {
        // Preserve existing messages.
    }

    public long insertIncoming(
        String address,
        String body,
        long date
    ) {
        if (address == null || body == null) return -1;

        SQLiteDatabase db = getWritableDatabase();

        Cursor existing = db.query(
            "messages",
            new String[]{"id"},
            "address = ? AND body = ? AND date = ?",
            new String[]{address, body, String.valueOf(date)},
            null, null, null
        );

        try {
            if (existing.moveToFirst()) return -1;
        } finally {
            existing.close();
        }

        ContentValues values = new ContentValues();
        values.put("address", address);
        values.put("body", body);
        values.put("date", date);
        values.put("type", 1);

        return db.insert("messages", null, values);
    }

    public Cursor getRecentMessages(int limit) {
        int safeLimit = Math.max(1, Math.min(limit, 200));

        return getReadableDatabase().query(
            "messages",
            new String[]{"id", "address", "body", "date", "type"},
            null, null, null, null,
            "date DESC",
            String.valueOf(safeLimit)
        );
    }
}
