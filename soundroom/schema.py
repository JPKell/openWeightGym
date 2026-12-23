"""Audio assets, kept on the control node,, voices, sharing and existing-batch ownership bindings."""
from db.migrations import Migration, suite_ids

SOUNDROOM = (Migration(1, "private audio assets, voices, group shares and job bindings", """
    CREATE TABLE IF NOT EXISTS soundroom_assets (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL,
        filename TEXT NOT NULL, sha256 TEXT NOT NULL, seconds DOUBLE PRECISION NOT NULL,
        rate INTEGER NOT NULL, channels INTEGER NOT NULL, bytes INTEGER NOT NULL,
        created DOUBLE PRECISION NOT NULL, metadata TEXT NOT NULL,
        favourite INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]');
    CREATE INDEX IF NOT EXISTS soundroom_assets_owner ON soundroom_assets(owner_id,kind,created);
    CREATE TABLE IF NOT EXISTS soundroom_jobs (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, model_id TEXT NOT NULL,
        model_name TEXT NOT NULL, payload TEXT NOT NULL, created DOUBLE PRECISION NOT NULL);
    CREATE TABLE IF NOT EXISTS soundroom_job_assets (
        job TEXT NOT NULL, asset TEXT NOT NULL, role TEXT NOT NULL,
        PRIMARY KEY(job,asset));
    CREATE TABLE IF NOT EXISTS soundroom_voices (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL,
        asset TEXT NOT NULL, transcript TEXT NOT NULL, description TEXT NOT NULL,
        consent DOUBLE PRECISION, created DOUBLE PRECISION NOT NULL);
    CREATE TABLE IF NOT EXISTS soundroom_shares (
        item TEXT NOT NULL, group_name TEXT NOT NULL,
        PRIMARY KEY(item,group_name));
    CREATE TABLE IF NOT EXISTS soundroom_preferences (
        owner_id TEXT PRIMARY KEY, settings TEXT NOT NULL);
"""), Migration(2, "saved voices keep a preferred model, a consent record and app metadata", """
    ALTER TABLE soundroom_voices ADD COLUMN details TEXT NOT NULL DEFAULT '{}';
"""), Migration(3, "application context for retained media assets", """
    ALTER TABLE soundroom_assets ADD COLUMN application TEXT;
    ALTER TABLE soundroom_assets ADD COLUMN application_declared INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE soundroom_assets ADD COLUMN project TEXT;
    ALTER TABLE soundroom_assets ADD COLUMN conversation TEXT;
    ALTER TABLE soundroom_assets ADD COLUMN operation TEXT;
    CREATE INDEX soundroom_job_assets_asset ON soundroom_job_assets(asset,role);
"""), Migration(4, "retain stable batch ownership after media record deletion", """
    ALTER TABLE soundroom_jobs ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
"""), Migration(5, "app authorization and context for retained audio jobs", """
    ALTER TABLE soundroom_jobs ADD COLUMN app_context TEXT;
"""), Migration(6, "suite object id beside each audio id", suite_ids("soundroom_assets")))
