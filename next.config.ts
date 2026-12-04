import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep FFmpeg's executable available in deployed audio functions.
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/audio/**": ["./node_modules/ffmpeg-static/ffmpeg*"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  // The phone app's web build lives in public/phone. Its files are served as-is;
  // any other /phone path loads its index.html so the app can route it.
  async rewrites() {
    return [{ source: "/phone/:path*", destination: "/phone/index.html" }];
  },
  // Testing track: ship the ffmpeg binary with the API routes that convert audio
  // (speech-to-text input and clips). Left unbundled so it finds its own binary.
  serverExternalPackages: ["ffmpeg-static"],
  outputFileTracingIncludes: { "/api/**": ["./node_modules/ffmpeg-static/ffmpeg"] },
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
