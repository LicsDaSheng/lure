import type { DatabaseSync } from 'node:sqlite';
import type {
  CatalogEntry,
  ProviderKind,
  ProviderModel,
} from '../../shared/models';
import { transaction } from '../database';

type Provider = {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  enabled: number;
  revision: number;
};
type StoredModel = Pick<ProviderModel, 'id' | 'name' | 'source'> & {
  manual: number;
  missing: number;
  enabled: number;
  reportedVision: number | null;
  visionOverride: number | null;
};
type Credential =
  | { type: 'oauth' | 'api_key'; encrypted: Uint8Array; expires: number | null }
  | { type: 'none'; encrypted: null; expires: null };
export type StoredCredential = Credential & { version: number };
const providers =
  'SELECT id, kind, name, base_url AS baseUrl, enabled, config_revision AS revision FROM model_providers';

export class ModelRepository {
  constructor(private readonly db: DatabaseSync) {}

  list() {
    return this.db
      .prepare(`${providers} ORDER BY created_at, id`)
      .all() as Provider[];
  }
  get(id: string) {
    return this.db.prepare(`${providers} WHERE id=?`).get(id) as
      | Provider
      | undefined;
  }
  byKind(kind: 'openai_codex' | 'deepseek') {
    return this.db.prepare(`${providers} WHERE kind=?`).get(kind) as
      | Provider
      | undefined;
  }
  credential(id: string) {
    return this.db
      .prepare(
        'SELECT auth_type AS type, encrypted_payload AS encrypted, expires_at AS expires, credential_version AS version FROM model_provider_credentials WHERE provider_id=?',
      )
      .get(id) as StoredCredential | undefined;
  }
  models(id: string): ProviderModel[] {
    return (
      this.db
        .prepare(
          `SELECT m.model_id AS id, m.name, m.is_manual AS manual, m.source, m.missing,
            COALESCE(pref.enabled,p.auto_enable_models) AS enabled,
            m.reported_vision AS reportedVision, m.vision_override AS visionOverride
          FROM provider_models m JOIN model_providers p ON p.id=m.provider_id
          LEFT JOIN provider_model_preferences pref ON pref.provider_id=m.provider_id AND pref.model_id=m.model_id
          WHERE m.provider_id=? ORDER BY m.model_id`,
        )
        .all(id) as StoredModel[]
    ).map(({ reportedVision, visionOverride, ...row }) => ({
      ...row,
      manual: !!row.manual,
      missing: !!row.missing,
      enabled: !!row.enabled,
      ...(reportedVision !== null && { reportedVision: !!reportedVision }),
      ...(visionOverride !== null && { visionOverride: !!visionOverride }),
    }));
  }

  save(
    input: Pick<Provider, 'id' | 'kind' | 'name' | 'baseUrl'>,
    credential?: Credential,
    manual?: string[],
    selected?: string[],
  ) {
    const { id, kind, name, baseUrl } = input;
    transaction(this.db, () => {
      const now = Date.now();
      // 新账号／端点不继承旧目录；更换端点时也不沿用手动输入的图片权限。
      if (credential) {
        const endpointChanged = this.get(id)?.baseUrl !== baseUrl;
        this.db
          .prepare(
            'DELETE FROM provider_models WHERE provider_id=? AND is_manual=0',
          )
          .run(id);
        this.db
          .prepare(
            `UPDATE provider_models SET source=NULL, missing=0, name=model_id,
              last_seen_at=NULL, reported_vision=NULL,
              vision_override=CASE WHEN ? THEN NULL ELSE vision_override END
             WHERE provider_id=?`,
          )
          .run(+endpointChanged, id);
      }
      this.db
        .prepare(`INSERT INTO model_providers(id,kind,name,base_url,created_at,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, base_url=excluded.base_url,
        updated_at=excluded.updated_at, config_revision=config_revision+1`)
        .run(id, kind, name, baseUrl, now, now);
      if (credential)
        this.db
          .prepare(`INSERT INTO model_provider_credentials(provider_id,auth_type,encrypted_payload,expires_at,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(provider_id) DO UPDATE SET auth_type=excluded.auth_type,encrypted_payload=excluded.encrypted_payload,
        expires_at=excluded.expires_at, updated_at=excluded.updated_at, credential_version=credential_version+1`)
          .run(
            id,
            credential.type,
            credential.encrypted,
            credential.expires,
            now,
          );
      if (manual !== undefined) this.replaceManual(id, manual);
      if (selected !== undefined) {
        // 勾选只写偏好，不能据此创建远程目录项或绕过可用性检查。
        this.db
          .prepare('UPDATE model_providers SET auto_enable_models=0 WHERE id=?')
          .run(id);
        this.db
          .prepare('DELETE FROM provider_model_preferences WHERE provider_id=?')
          .run(id);
        this.writePreferences(id, selected, true);
      }
    });
  }
  private writePreferences(id: string, modelIds: string[], enabled: boolean) {
    const write = this.db.prepare(
      `INSERT INTO provider_model_preferences(provider_id,model_id,enabled) VALUES(?,?,?)
      ON CONFLICT(provider_id,model_id) DO UPDATE SET enabled=excluded.enabled`,
    );
    for (const mid of new Set(modelIds)) write.run(id, mid, +enabled);
  }
  private replaceManual(id: string, manual: string[]) {
    const desired = new Set(manual);
    const current = this.db
      .prepare(
        'SELECT model_id AS id, source FROM provider_models WHERE provider_id=? AND is_manual=1',
      )
      .all(id) as Pick<ProviderModel, 'id' | 'source'>[];
    for (const row of current) {
      if (desired.delete(row.id)) continue;
      if (row.source) {
        this.db
          .prepare(
            'UPDATE provider_models SET is_manual=0 WHERE provider_id=? AND model_id=?',
          )
          .run(id, row.id);
      } else {
        this.db
          .prepare(
            'DELETE FROM provider_models WHERE provider_id=? AND model_id=?',
          )
          .run(id, row.id);
        this.db
          .prepare(
            'DELETE FROM provider_model_preferences WHERE provider_id=? AND model_id=?',
          )
          .run(id, row.id);
      }
    }
    // 和远程目录重名时仅加手动标记，保留原名称和开关。
    const tag = this.db.prepare(
      'UPDATE provider_models SET is_manual=1 WHERE provider_id=? AND model_id=?',
    );
    const add = this.db.prepare(
      'INSERT INTO provider_models(provider_id,model_id,name,is_manual) VALUES(?,?,?,1)',
    );
    const added: string[] = [];
    for (const mid of desired) {
      if (tag.run(id, mid).changes) continue;
      add.run(id, mid, mid);
      added.push(mid);
    }
    this.writePreferences(id, added, true);
  }
  setManualModels(id: string, manual: string[]) {
    return transaction(this.db, () => {
      if (this.get(id)?.kind !== 'openai_compatible') return false;
      this.replaceManual(id, manual);
      return true;
    });
  }
  renew(
    id: string,
    revision: number,
    version: number,
    encrypted: Uint8Array,
    expires: number,
  ) {
    return this.db
      .prepare(`UPDATE model_provider_credentials SET encrypted_payload=?,expires_at=?,updated_at=?,credential_version=credential_version+1
      WHERE provider_id=? AND auth_type='oauth' AND credential_version=? AND EXISTS(SELECT 1 FROM model_providers WHERE id=? AND config_revision=?)`)
      .run(encrypted, expires, Date.now(), id, version, id, revision).changes;
  }
  setEnabled(id: string, enabled: boolean) {
    return this.db
      .prepare(
        'UPDATE model_providers SET enabled=?, config_revision=config_revision+1,updated_at=? WHERE id=?',
      )
      .run(+enabled, Date.now(), id).changes;
  }
  setModelEnabled(id: string, mid: string, enabled: boolean) {
    return +this.setModelsEnabled(id, [mid], enabled);
  }
  setModelsEnabled(id: string, modelIds: string[], enabled: boolean) {
    return transaction(this.db, () => {
      const known = this.db.prepare(
        'SELECT 1 FROM provider_models WHERE provider_id=? AND model_id=?',
      );
      if (!modelIds.length || !modelIds.every((mid) => known.get(id, mid)))
        return false;
      this.writePreferences(id, modelIds, enabled);
      return true;
    });
  }
  setModelVision(id: string, mid: string, vision: boolean | null) {
    return this.db
      .prepare(
        `UPDATE provider_models SET vision_override=? WHERE provider_id=? AND model_id=?
         AND EXISTS (SELECT 1 FROM model_providers WHERE id=provider_models.provider_id AND kind='openai_compatible')`,
      )
      .run(vision === null ? null : +vision, id, mid).changes;
  }
  disconnect(id: string) {
    transaction(this.db, () => {
      this.db
        .prepare('DELETE FROM model_provider_credentials WHERE provider_id=?')
        .run(id);
      this.db
        .prepare(
          'UPDATE model_providers SET config_revision=config_revision+1,updated_at=? WHERE id=?',
        )
        .run(Date.now(), id);
    });
  }
  remove(id: string) {
    return this.db.prepare('DELETE FROM model_providers WHERE id=?').run(id)
      .changes;
  }
  publish(
    id: string,
    revision: number,
    source: 'sdk' | 'remote',
    entries: CatalogEntry[],
  ) {
    return transaction(this.db, () => {
      const current = this.get(id);
      if (!current?.enabled || current.revision !== revision) return false;
      this.db
        .prepare(
          'UPDATE provider_models SET missing=1, reported_vision=NULL WHERE provider_id=? AND source=?',
        )
        .run(id, source);
      const upsert =
        this.db.prepare(`INSERT INTO provider_models(provider_id,model_id,name,source,last_seen_at,reported_vision) VALUES(?,?,?,?,?,?)
        ON CONFLICT(provider_id,model_id) DO UPDATE SET name=excluded.name, source=excluded.source,
          missing=0, last_seen_at=excluded.last_seen_at, reported_vision=excluded.reported_vision`);
      const now = Date.now();
      for (const entry of entries)
        upsert.run(
          id,
          entry.id,
          entry.name,
          source,
          now,
          entry.reportedVision === undefined ? null : +entry.reportedVision,
        );
      return true;
    });
  }
}
