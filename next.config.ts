import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["better-sqlite3", "playwright"],
  experimental: { serverActions: { bodySizeLimit: "24mb" } },
};

export default config;
