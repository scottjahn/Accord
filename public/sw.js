// Shows "your move" when the multiplayer server says so. It caches nothing.
self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('Accord of Stars', {
      body: 'A game is waiting for you.',
      // One notice at a time, however many arrive while the device is away.
      tag: 'accord-move',
      renotify: true,
      icon: 'icon-192.png',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url.startsWith(self.registration.scope));
      return open ? open.focus() : self.clients.openWindow(self.registration.scope);
    }),
  );
});
