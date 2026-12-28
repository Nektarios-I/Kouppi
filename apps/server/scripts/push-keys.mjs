/** Makes a new pair of keys for notifications. Enter them on the server; never put them in a file here. */
import webpush from "web-push";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY   ${publicKey}\nVAPID_PRIVATE_KEY  ${privateKey}   (secret)`);
