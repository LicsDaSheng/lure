import type { DatabaseSync } from 'node:sqlite';
import { safeStorage, shell } from 'electron';
import { type OAuthCredential, oauthCredential } from '../../shared/models';
import type { Host } from '../runtime/host';
import { discoverModels, ModelFailure } from './discovery';
import { ModelRepository } from './repository';
import { ModelService } from './service';
import { readUsage } from './usage';

function requireEncryption() {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' &&
      !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
        safeStorage.getSelectedStorageBackend(),
      ))
  )
    throw new ModelFailure('storage');
}

export function desktopModels(
  db: DatabaseSync,
  host: Host,
  notify: () => void,
) {
  return new ModelService(new ModelRepository(db), {
    vault: {
      seal(value) {
        requireEncryption();
        return safeStorage.encryptString(value);
      },
      open(value) {
        requireEncryption();
        return safeStorage.decryptString(Buffer.from(value));
      },
    },
    login: async (interaction) => {
      requireEncryption();
      const reply = await host.codex(
        { type: 'codex-login', requestId: interaction.id },
        interaction.signal,
        (event) => {
          if (event.type === 'codex-browser') interaction.browser(event.url);
          else if (event.type === 'codex-prompt') interaction.manual();
        },
      );
      if (reply.type === 'codex-failed') throw new ModelFailure(reply.reason);
      return oauthCredential.parse(reply.value);
    },
    renew: async (credential: OAuthCredential, signal) => {
      const reply = await host.codex(
        { type: 'codex-renew', requestId: crypto.randomUUID(), credential },
        signal,
      );
      if (reply.type === 'codex-failed') throw new ModelFailure(reply.reason);
      return oauthCredential.parse(reply.value);
    },
    codexList: async (signal) => {
      const reply = await host.codex(
        { type: 'codex-list', requestId: crypto.randomUUID() },
        signal,
      );
      if (reply.type === 'codex-failed' || !Array.isArray(reply.value))
        throw new ModelFailure('unavailable');
      return reply.value;
    },
    submit: (id, value) => host.submitCodex(id, value),
    discover: discoverModels,
    usage: readUsage,
    openBrowser: (url) => shell.openExternal(url),
    notify,
  });
}
