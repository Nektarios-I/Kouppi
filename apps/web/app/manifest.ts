import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "KOUPPI",
    short_name: "KOUPPI",
    description: "Fast, casual Cypriot card game — play with friends online.",
    start_url: "/",
    display: "standalone",
    background_color: "#060612",
    theme_color: "#060612",
    orientation: "any",
    icons: [
      { src: "/icons/kouppi-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/kouppi-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/kouppi-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
