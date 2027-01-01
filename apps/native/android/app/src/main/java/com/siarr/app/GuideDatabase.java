package com.siarr.app;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.room.Dao;
import androidx.room.Database;
import androidx.room.Entity;
import androidx.room.Ignore;
import androidx.room.Index;
import androidx.room.Insert;
import androidx.room.PrimaryKey;
import androidx.room.Query;
import androidx.room.Room;
import androidx.room.RoomDatabase;
import androidx.room.Transaction;
import androidx.room.migration.Migration;
import androidx.sqlite.db.SupportSQLiteDatabase;

import java.io.File;
import java.util.List;

@Database(entities = {GuideDatabase.Programme.class, GuideDatabase.Header.class,
    GuideDatabase.Chunk.class}, version = 2, exportSchema = false)
public abstract class GuideDatabase extends RoomDatabase {
  private static GuideDatabase instance;
  private static final Migration MIGRATION_1_2 = new Migration(1, 2) {
    @Override
    public void migrate(@NonNull SupportSQLiteDatabase database) {
      database.execSQL("ALTER TABLE programmes ADD COLUMN subtitle TEXT");
    }
  };

  public static synchronized GuideDatabase open(Context context) {
    if (instance == null) {
      Context app = context.getApplicationContext();
      File file = new File(app.getNoBackupFilesDir(), "siarr-guide.db");
      instance = Room.databaseBuilder(app, GuideDatabase.class, file.getAbsolutePath())
          .addMigrations(MIGRATION_1_2)
          .fallbackToDestructiveMigrationOnDowngrade()
          .build();
    }
    return instance;
  }

  public abstract Store store();

  @Entity(tableName = "programmes", indices = {
      @Index(value = {"batchId", "channel", "start", "stop"})
  })
  public static final class Programme {
    @PrimaryKey(autoGenerate = true) public final long id;
    public final long batchId;
    @NonNull public final String channel;
    public final long start;
    public final long stop;
    @NonNull public final String title;
    @Nullable public final String description;
    @Nullable public final String subtitle;

    @Ignore
    public Programme(long batchId, @NonNull String channel, long start, long stop,
        @NonNull String title, @Nullable String description, @Nullable String subtitle) {
      this(0, batchId, channel, start, stop, title, description, subtitle);
    }

    public Programme(long id, long batchId, @NonNull String channel, long start, long stop,
        @NonNull String title, @Nullable String description, @Nullable String subtitle) {
      this.id = id;
      this.batchId = batchId;
      this.channel = channel;
      this.start = start;
      this.stop = stop;
      this.title = title;
      this.description = description;
      this.subtitle = subtitle;
    }
  }

  @Entity(tableName = "snapshots")
  public static class Header {
    @PrimaryKey @NonNull public final String owner;
    @NonNull public final String source;
    public final long batchId;
    public final long syncedAt;
    public final int count;

    public Header(@NonNull String owner, @NonNull String source, long batchId, long syncedAt, int count) {
      this.owner = owner;
      this.source = source;
      this.batchId = batchId;
      this.syncedAt = syncedAt;
      this.count = count;
    }
  }

  public static final class Snapshot extends Header {
    @NonNull public final String catalogue;

    public Snapshot(@NonNull String owner, @NonNull String source, long batchId,
        @NonNull String catalogue, long syncedAt, int count) {
      super(owner, source, batchId, syncedAt, count);
      this.catalogue = catalogue;
    }
  }

  @Entity(tableName = "catalogue_chunks", primaryKeys = {"batchId", "part"})
  public static final class Chunk {
    public final long batchId;
    public final int part;
    @NonNull public final String data;

    public Chunk(long batchId, int part, @NonNull String data) {
      this.batchId = batchId;
      this.part = part;
      this.data = data;
    }
  }

  @Dao
  public abstract static class Store {
    // Keep each Base64 row well below Android's CursorWindow size.
    private static final int CHUNK_SIZE = 128 * 1024;

    @Query("SELECT * FROM snapshots WHERE owner = :owner")
    @Nullable abstract Header header(String owner);

    @Query("SELECT data FROM catalogue_chunks WHERE batchId = :batchId ORDER BY part")
    abstract List<String> chunks(long batchId);

    @Transaction
    @Nullable
    public Snapshot snapshot(String owner) {
      Header h = header(owner);
      if (h == null) return null;
      StringBuilder catalogue = new StringBuilder();
      for (String chunk : chunks(h.batchId)) catalogue.append(chunk);
      return new Snapshot(h.owner, h.source, h.batchId, catalogue.toString(), h.syncedAt, h.count);
    }

    @Insert
    public abstract void insert(List<Programme> rows);

    @Insert
    abstract void insertHeader(Header header);

    @Insert
    abstract void insertChunk(Chunk chunk);

    @Query("SELECT owner FROM snapshots ORDER BY syncedAt DESC, rowid DESC LIMIT -1 OFFSET 4")
    abstract List<String> expiredOwners();

    @Transaction
    public void promote(Snapshot next) {
      remove(next.owner, next.batchId);
      insertHeader(next);
      for (int offset = 0; offset < next.catalogue.length(); offset += CHUNK_SIZE) {
        int end = Math.min(offset + CHUNK_SIZE, next.catalogue.length());
        insertChunk(new Chunk(next.batchId, offset / CHUNK_SIZE, next.catalogue.substring(offset, end)));
      }
      for (String owner : expiredOwners()) remove(owner, 0);
    }

    @Query("DELETE FROM snapshots WHERE owner = :owner")
    abstract void deleteHeader(String owner);

    @Query("DELETE FROM catalogue_chunks WHERE batchId = :batchId")
    abstract void deleteChunks(long batchId);

    private void remove(String owner, long keepBatch) {
      Header old = header(owner);
      if (old == null) return;
      deleteHeader(owner);
      deleteChunks(old.batchId);
      if (old.batchId != keepBatch) discard(old.batchId);
    }

    @Transaction
    public void forget(String owner) {
      remove(owner, 0);
    }

    @Query("DELETE FROM programmes WHERE batchId = :batchId " +
        "AND NOT EXISTS (SELECT 1 FROM snapshots WHERE batchId = :batchId)")
    public abstract void discard(long batchId);

    @Query("DELETE FROM programmes WHERE batchId NOT IN (SELECT batchId FROM snapshots)")
    public abstract void prune();

    // A malformed feed with thousands of overlapping entries must not fill the TV heap.
    @Query("SELECT * FROM programmes WHERE batchId = :batchId AND channel IN (:channels) " +
        "AND :start < :stop AND start < :stop AND stop > :start ORDER BY channel, start LIMIT 16384")
    public abstract List<Programme> window(long batchId, List<String> channels, long start, long stop);
  }
}
