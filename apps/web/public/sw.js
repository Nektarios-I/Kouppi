/** Shows notifications while KOUPPI is closed. It stores no pages and changes no requests. */
self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data.json();
  } catch {
    // Show at least the name.
  }
  event.waitUntil(
    self.registration.showNotification(message.title || "KOUPPI", {
      body: message.body || "",
      tag: message.tag,
      icon: "/icons/kouppi-192.png",
      data: { url: message.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const open = windows[0];
      if (!open) return self.clients.openWindow(url.href);
      await open.focus();
      // A page this worker does not control cannot be sent elsewhere; then open a new one.
      return open.navigate(url.href).catch(() => self.clients.openWindow(url.href));
    })
  );
});
