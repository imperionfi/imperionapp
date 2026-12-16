import { join } from "node:path";
import type { NextConfig } from "next";

const headers = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // STANDALONE=1 builds one self-contained folder for the server
  output: process.env.STANDALONE ? "standalone" : undefined,
  experimental: { staleTimes: { dynamic: 60, static: 300 } },
  headers: async () => [{ source: "/:path*", headers }],
  turbopack: {
    // the SDK lives next door, in ../protocol/packages/sdk
    root: join(import.meta.dirname, ".."),
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
};

export default nextConfig;
