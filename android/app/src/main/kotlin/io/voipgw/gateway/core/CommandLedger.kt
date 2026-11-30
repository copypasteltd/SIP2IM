package io.voipgw.gateway.core

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import io.voipgw.gateway.platform.CapabilityProber

/** Durable cached command acknowledgments. This ledger alone does not authorize side effects. */
class CommandLedger(context: Context) : SQLiteOpenHelper(context.applicationContext, "command_ledger.db", null, 5) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE acknowledgments (id TEXT PRIMARY KEY, error TEXT NOT NULL, created INTEGER NOT NULL, command_type TEXT, payload TEXT, binding_id TEXT)")
        db.execSQL("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        createProbes(db)
        createBindingConfig(db)
    }
    private fun createBindingConfig(db: SQLiteDatabase) {
        // Unscoped legacy config remains on disk but cannot initialize a different binding.
        db.execSQL("CREATE TABLE binding_config (binding_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(binding_id, key))")
    }
    private fun createProbes(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE capability_probe (binding_id TEXT NOT NULL, name TEXT NOT NULL, result TEXT NOT NULL, probed_at INTEGER NOT NULL, detail TEXT, PRIMARY KEY(binding_id, name))")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 5) createBindingConfig(db)
        if (oldVersion < 4) {
            db.execSQL("ALTER TABLE acknowledgments ADD COLUMN binding_id TEXT")
            createProbes(db)
        }
        if (oldVersion < 3) db.execSQL("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE acknowledgments ADD COLUMN command_type TEXT")
            db.execSQL("ALTER TABLE acknowledgments ADD COLUMN payload TEXT")
        }
    }
    internal fun config(bindingId: String, key: String): String? = readableDatabase.query("binding_config", arrayOf("value"),
        "binding_id = ? AND key = ?", arrayOf(bindingId, key), null, null, null).use { if (it.moveToFirst()) it.getString(0) else null }

    @Synchronized internal fun applyConfig(bindingId: String, values: Map<String, String>) {
        val db = writableDatabase
        db.beginTransaction()
        try { writeConfig(db, bindingId, values); db.setTransactionSuccessful() } finally { db.endTransaction() }
    }

    private fun writeConfig(db: SQLiteDatabase, bindingId: String, values: Map<String, String>) {
        for ((key, value) in values) check(db.insertWithOnConflict("binding_config", null, ContentValues().apply {
            put("binding_id", bindingId); put("key", key); put("value", value)
        }, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
    }

    @Synchronized internal fun rememberConfig(bindingId: String, id: String, payload: String, error: String, values: Map<String, String>): String =
        storeTyped(id, "config.update", payload, error, bindingId) { db -> writeConfig(db, bindingId, values) }

    /** Runs a call command at most once per command ID; replays return the stored outcome. */
    @Synchronized internal fun rememberCall(bindingId: String, id: String, type: String, payload: String, execute: () -> String): String {
        val prior = readableDatabase.query("acknowledgments", arrayOf("error", "command_type", "payload", "binding_id"), "id = ?", arrayOf(id), null, null, null).use {
            if (!it.moveToFirst()) null
            else if (it.getString(1) != type || it.getString(2) != payload || it.getString(3) != bindingId) "CONFLICT" else it.getString(0)
        }
        if (prior != null) return prior
        return storeTyped(id, type, payload, execute(), bindingId) { }
    }

    @Synchronized internal fun rememberTyped(bindingId: String, id: String, type: String, payload: String, error: String): String =
        storeTyped(id, type, payload, error, bindingId) { }

    @Synchronized internal fun rememberProbe(
        id: String,
        bindingId: String,
        payload: String,
        error: String,
        observe: () -> Map<String, CapabilityProber.Observation>
    ): String = storeTyped(id, "probe.run", payload, error, bindingId) { db ->
        for ((name, item) in observe()) {
            if (item.probedAt == 0L) continue
            check(db.insertWithOnConflict("capability_probe", null, ContentValues().apply {
                put("binding_id", bindingId)
                put("name", name)
                put("result", item.result)
                put("probed_at", item.probedAt)
                put("detail", item.detail)
            }, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
        }
    }

    @Synchronized internal fun probeObservations(bindingId: String): Map<String, CapabilityProber.Observation> =
        readableDatabase.query("capability_probe", arrayOf("name", "result", "probed_at", "detail"),
            "binding_id = ?", arrayOf(bindingId), null, null, null).use { rows ->
            val result = mutableMapOf<String, CapabilityProber.Observation>()
            while (rows.moveToNext()) {
                result[rows.getString(0)] = CapabilityProber.Observation(rows.getString(1), rows.getLong(2), rows.getString(3))
            }
            result
        }

    private fun storeTyped(id: String, type: String, payload: String, error: String, bindingId: String? = null, apply: (SQLiteDatabase) -> Unit): String {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val inserted = db.insertWithOnConflict("acknowledgments", null, ContentValues().apply {
                put("id", id); put("error", error); put("created", System.currentTimeMillis())
                put("command_type", type); put("payload", payload); put("binding_id", bindingId)
            }, SQLiteDatabase.CONFLICT_IGNORE) != -1L
            val result = db.query("acknowledgments", arrayOf("error", "command_type", "payload", "binding_id"), "id = ?", arrayOf(id), null, null, null).use {
                check(it.moveToFirst())
                if (it.getString(1) != type || it.getString(2) != payload || it.getString(3) != bindingId) "CONFLICT" else it.getString(0)
            }
            if (inserted && result.isEmpty()) apply(db)
            db.execSQL("DELETE FROM acknowledgments WHERE rowid NOT IN (SELECT rowid FROM acknowledgments ORDER BY rowid DESC LIMIT 500)")
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }
    @Synchronized fun remember(id: String, error: String): String {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.insertWithOnConflict("acknowledgments", null, ContentValues().apply {
                put("id", id); put("error", error); put("created", System.currentTimeMillis())
            }, SQLiteDatabase.CONFLICT_IGNORE)
            val saved = db.query("acknowledgments", arrayOf("error"), "id = ?", arrayOf(id), null, null, null).use {
                check(it.moveToFirst()); it.getString(0)
            }
            db.execSQL("DELETE FROM acknowledgments WHERE rowid NOT IN (SELECT rowid FROM acknowledgments ORDER BY rowid DESC LIMIT 500)")
            db.setTransactionSuccessful()
            return saved
        } finally { db.endTransaction() }
    }
}
