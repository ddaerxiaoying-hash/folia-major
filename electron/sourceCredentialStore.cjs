const { BUILTIN_SOURCE_TABLE } = require('./modSystem/builtinSources.cjs');

// Keep legacy credentials in the original profile-local store. Only trusted rows can specify files.
// The source API checks each mod's key grants before it calls this adapter.
function sourceCredentialStore(settings, Store) {
    const files = new Map();
    const stores = new Map();
    for (const row of Object.values(BUILTIN_SOURCE_TABLE)) {
        if (row.storeName) for (const key of row.storeKeys) files.set(key, row.storeName);
    }
    function target(key) {
        const name = files.get(key);
        if (!name) return settings;
        if (!stores.has(name)) stores.set(name, new Store({ projectName: 'Folia', name }));
        return stores.get(name);
    }
    return {
        get: key => target(key).get(key),
        has: key => target(key).has(key),
        set: (key, value) => target(key).set(key, value),
        delete: key => target(key).delete(key),
    };
}
module.exports = { sourceCredentialStore };
