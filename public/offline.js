// Each queued text has its own key so simultaneous tabs cannot overwrite each other's sends.
export function outbox(storage, account) {
  const prefix = 'chatterbox.outbox.' + account + '.';
  return {
    list() {
      const items = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key?.startsWith(prefix)) items.push(JSON.parse(storage.getItem(key)));
      }
      return items.sort((a, b) => a.time - b.time || a.clientId.localeCompare(b.clientId));
    },
    put(item) { storage.setItem(prefix + item.clientId, JSON.stringify(item)); },
    remove(id) { storage.removeItem(prefix + id); },
  };
}

export function newClientId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}
