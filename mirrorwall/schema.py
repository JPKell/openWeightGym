"""Control-node-owned image assets, workflow presets, workflow graphs and existing-batch ownership bindings."""
from db.migrations import Migration, suite_ids

MIRRORWALL = (Migration(1,"private image assets and versioned workflow presets","""
    CREATE TABLE IF NOT EXISTS mirrorwall_assets (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL,
        filename TEXT NOT NULL, sha256 TEXT NOT NULL, width INTEGER NOT NULL,
        height INTEGER NOT NULL, bytes INTEGER NOT NULL, created DOUBLE PRECISION NOT NULL,
        metadata TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS mirrorwall_assets_owner ON mirrorwall_assets(owner_id,created);
    CREATE TABLE IF NOT EXISTS mirrorwall_jobs (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, model_id TEXT NOT NULL,
        model_name TEXT NOT NULL, payload TEXT NOT NULL, created DOUBLE PRECISION NOT NULL);
    CREATE TABLE IF NOT EXISTS mirrorwall_job_assets (
        job TEXT NOT NULL, asset TEXT NOT NULL, role TEXT NOT NULL,
        PRIMARY KEY(job,asset));
    CREATE TABLE IF NOT EXISTS mirrorwall_presets (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL,
        version INTEGER NOT NULL, model_id TEXT NOT NULL, model_name TEXT NOT NULL,
        settings TEXT NOT NULL, updated DOUBLE PRECISION NOT NULL);
    CREATE TABLE IF NOT EXISTS mirrorwall_preferences (
        owner_id TEXT PRIMARY KEY, settings TEXT NOT NULL);
"""),Migration(2,'stable ownership for new batch uploads',"""
    CREATE TABLE IF NOT EXISTS mirrorwall_uploads (
        file_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);
"""),Migration(3,'image workflow version history',"""
    CREATE TABLE IF NOT EXISTS mirrorwall_preset_versions (
        id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
        model_id TEXT NOT NULL, model_name TEXT NOT NULL, settings TEXT NOT NULL,
        updated DOUBLE PRECISION NOT NULL, PRIMARY KEY(id,version));
    INSERT INTO mirrorwall_preset_versions (id,version,name,model_id,model_name,settings,updated)
        SELECT id,version,name,model_id,model_name,settings,updated FROM mirrorwall_presets;
"""),Migration(4,'advanced image workflow graphs and their versions',"""
    CREATE TABLE IF NOT EXISTS mirrorwall_graphs (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        version INTEGER NOT NULL, published INTEGER NOT NULL, author TEXT NOT NULL,
        document TEXT NOT NULL, updated DOUBLE PRECISION NOT NULL);
    CREATE TABLE IF NOT EXISTS mirrorwall_graph_versions (
        id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL,
        author TEXT NOT NULL, document TEXT NOT NULL, updated DOUBLE PRECISION NOT NULL,
        published DOUBLE PRECISION, PRIMARY KEY(id,version));
"""),Migration(5,'application context for retained media assets',"""
    ALTER TABLE mirrorwall_assets ADD COLUMN application TEXT;
    ALTER TABLE mirrorwall_assets ADD COLUMN application_declared INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE mirrorwall_assets ADD COLUMN project TEXT;
    ALTER TABLE mirrorwall_assets ADD COLUMN conversation TEXT;
    ALTER TABLE mirrorwall_assets ADD COLUMN operation TEXT;
    CREATE INDEX mirrorwall_job_assets_asset ON mirrorwall_job_assets(asset,role);
"""),Migration(6,'retain stable batch ownership after media record deletion',"""
    ALTER TABLE mirrorwall_jobs ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
"""),Migration(7,'app authorization and context for retained image jobs',"""
    ALTER TABLE mirrorwall_jobs ADD COLUMN app_context TEXT;
"""),Migration(8,'suite object id beside each image and video id',suite_ids('mirrorwall_assets')))
