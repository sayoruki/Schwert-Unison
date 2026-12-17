import type { DatabaseSync } from 'node:sqlite';

export interface SqliteMigration {
  version: number;
  name: string;
  upSql: string;
}

export const CURRENT_SQLITE_SCHEMA_VERSION = 1;

export const SQLITE_MIGRATIONS: SqliteMigration[] = [
  {
    version: 1,
    name: '001_initial_library_schema',
    upSql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assets (
        asset_id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        asset_kind TEXT NOT NULL,
        logical_category TEXT NOT NULL,
        current_preferred_version_id TEXT,
        tags_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS asset_versions (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        semver TEXT NOT NULL,
        alpha_profile TEXT NOT NULL,
        version_class TEXT NOT NULL,
        derivation_operation TEXT NOT NULL,
        root_original_version_id TEXT NOT NULL,
        parent_version_id TEXT,
        restored_from_version_id TEXT,
        superseded_by_version_id TEXT,
        source_blob_sha256 TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        structure_json TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        anatomy_coverage_json TEXT,
        composite_assembly_json TEXT,
        relationships_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id),
        FOREIGN KEY (asset_id) REFERENCES assets(asset_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS version_layers (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        layer_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        logical_category TEXT NOT NULL,
        sub_part_role TEXT,
        render_slot TEXT NOT NULL,
        base_z_order REAL NOT NULL,
        layer_json TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id, layer_id),
        FOREIGN KEY (asset_id, version_id) REFERENCES asset_versions(asset_id, version_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS assembly_overrides (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        override_id TEXT NOT NULL,
        target_instance_slot_id TEXT NOT NULL,
        target_layer_id TEXT NOT NULL,
        source_asset_id TEXT NOT NULL,
        source_version_id TEXT NOT NULL,
        override_json TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id, override_id),
        FOREIGN KEY (asset_id, version_id) REFERENCES asset_versions(asset_id, version_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS technical_validations (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        status TEXT NOT NULL,
        validator_version TEXT NOT NULL,
        validated_at TEXT,
        record_json TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id),
        FOREIGN KEY (asset_id, version_id) REFERENCES asset_versions(asset_id, version_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS editorial_approvals (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        status TEXT NOT NULL,
        reviewer_id TEXT,
        decided_at TEXT,
        policy_version TEXT,
        record_json TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id),
        FOREIGN KEY (asset_id, version_id) REFERENCES asset_versions(asset_id, version_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS runtime_compatibilities (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        target_key TEXT NOT NULL,
        target_id TEXT NOT NULL,
        contract_version TEXT NOT NULL,
        status TEXT NOT NULL,
        checked_at TEXT,
        record_json TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id, target_key),
        FOREIGN KEY (asset_id, version_id) REFERENCES asset_versions(asset_id, version_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS asset_export_verifications (
        asset_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        export_target_key TEXT NOT NULL,
        verification_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        contract_version TEXT NOT NULL,
        export_mode TEXT NOT NULL,
        status TEXT NOT NULL,
        verified_at TEXT,
        record_json TEXT NOT NULL,
        PRIMARY KEY (asset_id, version_id, export_target_key),
        FOREIGN KEY (asset_id, version_id) REFERENCES asset_versions(asset_id, version_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS deployment_packages (
        package_id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL,
        contract_version TEXT NOT NULL,
        export_mode TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        included_versions_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS package_export_verifications (
        package_id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL,
        status TEXT NOT NULL,
        verified_at TEXT,
        record_json TEXT NOT NULL,
        FOREIGN KEY (package_id) REFERENCES deployment_packages(package_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS blob_refs (
        sha256 TEXT PRIMARY KEY,
        byte_length INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS library_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_assets_kind_cat ON assets(asset_kind, logical_category);
      CREATE INDEX IF NOT EXISTS idx_versions_asset_created ON asset_versions(asset_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_layers_cat_slot ON version_layers(logical_category, render_slot);
      CREATE INDEX IF NOT EXISTS idx_editorial_status ON editorial_approvals(status);
    `,
  },
];

export function applySqliteMigrations(db: DatabaseSync): {
  currentVersion: number;
  appliedVersions: number[];
} {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>;
  const appliedSet = new Set(appliedRows.map((row) => row.version));
  const appliedVersions: number[] = [];

  for (const migration of SQLITE_MIGRATIONS) {
    if (appliedSet.has(migration.version)) {
      continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.upSql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
      appliedVersions.push(migration.version);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const latest = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM schema_migrations')
    .get() as { max_ver: number };

  return {
    currentVersion: latest.max_ver,
    appliedVersions,
  };
}
