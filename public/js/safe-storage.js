(function () {
  if (window.__safeStorage) return;

  const mem = new Map();
  let persistentOK = null;

  function canUsePersistent() {
    if (persistentOK !== null) return persistentOK;
    try {
      const k = '__visa_storage_test__';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      persistentOK = true;
    } catch (e) {
      persistentOK = false;
    }
    return persistentOK;
  }

  function getPersistent() {
    try { return window.localStorage; } catch { return null; }
  }

  const api = {
    isPersistent: () => canUsePersistent(),
    getItem: (key) => {
      const k = String(key);
      if (canUsePersistent()) {
        const ls = getPersistent();
        if (ls) { try { return ls.getItem(k); } catch (e) {} }
      }
      return mem.has(k) ? mem.get(k) : null;
    },
    setItem: (key, value) => {
      const k = String(key);
      const v = String(value);
      if (canUsePersistent()) {
        const ls = getPersistent();
        if (ls) { try { ls.setItem(k, v); return; } catch (e) {} }
      }
      mem.set(k, v);
    },
    removeItem: (key) => {
      const k = String(key);
      if (canUsePersistent()) {
        const ls = getPersistent();
        if (ls) { try { ls.removeItem(k); } catch (e) {} }
      }
      mem.delete(k);
    },
    clear: () => {
      if (canUsePersistent()) {
        const ls = getPersistent();
        if (ls) { try { ls.clear(); } catch (e) {} }
      }
      mem.clear();
    }
  };

  window.__safeStorage = api;
})();
