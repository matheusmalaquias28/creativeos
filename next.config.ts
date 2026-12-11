import type { NextConfig } from "next";

import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  outputFileTracingIncludes: {
    "/api/cron/creative-demand-due-dates": ["./lib/design/fonts/{poppins,instrument-serif,bebas-neue}/*.woff2"],
    "/api/creative-agent/redo": ["./lib/design/fonts/{poppins,instrument-serif,bebas-neue}/*.woff2"],
  },
  experimental: {
    serverActions: {
      // Reference uploads allow up to 10MB per file (multiple files per request).
      bodySizeLimit: "50mb",
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
    ],
  },
};

export default nextConfig;
