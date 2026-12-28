const dev = process.env.NODE_ENV !== "production";

/** The game server, over both http(s) and ws(s). Without an address it is on this computer: see lib/serverUrl.ts. */
function gameServer() {
  try {
    const { origin } = new URL(process.env.NEXT_PUBLIC_SERVER_URL);
    return `${origin} ${origin.replace(/^http/, "ws")}`;
  } catch {
    return ["localhost:4000", "127.0.0.1:4000"].map((host) => `http://${host} ws://${host}`).join(" ");
  }
}

const policy = [
  "default-src 'self'",
  // Next.js starts its pages with small scripts inside the page itself.
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ${gameServer()}${dev ? " http: ws:" : ""}`, // while developing: also a phone on the home network
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Do not fail production builds due to ESLint config issues.
  eslint: { ignoreDuringBuilds: true },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: policy },
        { key: "X-Frame-Options", value: "DENY" }, // for browsers that do not know frame-ancestors
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
      ],
    },
  ],
};

export default nextConfig;
