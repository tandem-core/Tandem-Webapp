import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep FFmpeg's executable available in deployed audio functions.
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/audio/**": ["./node_modules/ffmpeg-static/ffmpeg*"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      // Only the Tailwind entry uses this loader; CSS modules use Next's loader.
      "globals.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
