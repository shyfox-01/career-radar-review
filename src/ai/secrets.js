// API keys. In the desktop app they are encrypted with the operating system's key store
// (Windows DPAPI, macOS Keychain) before they touch the disk. Where no key store is
// available, a key lives in memory only and is asked for again after a restart.
export function createSecretStore({ repository, cipher = null }) {
  const memory = new Map();
  let saved = null;
  let usable = null;

  async function persistent() {
    if (usable !== null) return usable;
    try {
      usable = Boolean(cipher && (await cipher.available()));
    } catch {
      usable = false;
    }
    return usable;
  }

  async function load() {
    if (saved) return saved;
    const value = (await persistent()) ? await repository.load() : null;
    saved = value?.keys && typeof value.keys === "object" ? { ...value.keys } : {};
    return saved;
  }

  return {
    persistent,
    async has(id) {
      if (memory.has(id)) return true;
      return Boolean((await load())[id]);
    },
    async get(id) {
      if (memory.has(id)) return memory.get(id);
      const sealed = (await load())[id];
      if (!sealed) return null;
      try {
        const value = await cipher.decrypt(sealed);
        memory.set(id, value);
        return value;
      } catch {
        // A key sealed under another user account or machine cannot be opened here.
        return null;
      }
    },
    async set(id, value) {
      memory.set(id, value);
      if (!(await persistent())) return;
      const keys = await load();
      keys[id] = await cipher.encrypt(value);
      await repository.save({ keys });
    },
    async remove(id) {
      memory.delete(id);
      const keys = await load();
      if (!(id in keys)) return;
      delete keys[id];
      await repository.save({ keys });
    },
  };
}

// Electron's safeStorage, adapted. On Linux without a keyring safeStorage falls back to
// a fixed password, which is not real protection, so keys stay in memory there.
export function electronCipher(safeStorage, platform = process.platform) {
  return {
    async available() {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      return platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
    },
    async encrypt(text) {
      return Buffer.from(await safeStorage.encryptStringAsync(text)).toString("base64");
    },
    async decrypt(data) {
      const opened = await safeStorage.decryptStringAsync(Buffer.from(String(data), "base64"));
      return opened.result;
    },
  };
}
