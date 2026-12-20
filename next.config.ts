import type { NextConfig } from 'next'

import { getImageRemotePatterns } from '@/lib/config/nextImageRemotePatterns'
import {
  STATS_CARD_FONT_DIR,
  STATS_CARD_FONT_LICENSE,
  statsCardFontFiles
} from '@/lib/services/bluesky/statsCardFonts'
// Direct sub-path import required: the barrel loads csp.ts which reads
// deployment env vars at call time, violating build-time isolation rules.
import { getStaticSecurityHeaders } from '@/lib/utils/http-headers/static'
import packageJson from '@/package.json'

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_VERSION: packageJson.version
  },
  reactStrictMode: true,
  // The React Compiler (babel-plugin-react-compiler, pinned in package.json)
  // memoizes client components and hooks at build time, so new code needs no
  // manual `useMemo`/`useCallback`/`memo` for performance. The default 'infer'
  // mode skips a function where it detects a Rules-of-React violation, or that
  // contains try/finally. It cannot see globals (`window.*`), module-level
  // mutable state, calls with no reactive arguments (`Date.now()`) or unused
  // memo deps; those compile with changed behavior, so read them through state,
  // `useSyncExternalStore` or an effect. Existing manual memoization stays.
  reactCompiler: true,
  // Handle slash removal through redirects() below so the exact Wahoo webhook
  // URL can keep its trailing slash, including requests Next routes internally.
  skipTrailingSlashRedirect: true,
  output: process.env.BUILD_STANDALONE ? 'standalone' : undefined,
  typescript: {
    // The `tsc` CLI checks every file its config includes, so the build reads a
    // tsconfig that drops `*.test.ts(x)` — those are `yarn typecheck`'s job and
    // carry a pre-existing error backlog. Everything else the project includes
    // (app, lib, scripts, root files) is checked, which is more than the old
    // compiler-API checker covered: it only walked the app's module graph.
    tsconfigPath: 'tsconfig.build.json'
  },
  experimental: {
    // TypeScript 7 ships no JavaScript compiler API, so Next type-checks by
    // running the project-local `tsc` CLI. This has been Next's default since 16.3;
    // it is pinned here to keep the coupling with `tsconfigPath` above
    // explicit. Next resolves the CLI from the package named `typescript` and
    // needs its `bin.tsc`: never alias that package (e.g. to
    // @typescript/typescript6 for a side-by-side install) while this is on, or
    // `next build` runs `yarn add --dev typescript` itself mid-build and
    // rewrites package.json. See docs/setup.md -> Build, Test, and Development
    // Commands.
    useTypeScriptCli: true,
    // Next 16.5 defaults this to 'security': `next dev` then appends a
    // "Next.js upgrade reminders" block to AGENTS.md on every start, and both
    // `next dev` and `next build` check Next's advisories and nudge for an
    // upgrade (the DevTools security warning included). Vulnerable versions
    // reach this repo as Dependabot alerts and go through reviewed PRs.
    agentUpgrade: false
  },
  // sharp's native *.node binary dlopen's its libvips shared library via a
  // native RPATH, which the standalone tracer (@vercel/nft) cannot follow.
  // Since sharp 0.35 the runtime @img/sharp-libvips-* package is no longer
  // require()d from JS, so the tracer drops libvips-cpp.so from the standalone
  // output and sharp fails to load at runtime. Force the full sharp + @img
  // install (both the top-level and the copy nested under node_modules/sharp,
  // which "node_modules/sharp/**" also covers) into the trace. The Dockerfile
  // re-copies these as a guaranteed fallback in case hoisting or glob matching
  // ever changes.
  // Similarly, @google-cloud/tasks dynamically loads protos/protos.json and
  // client configs via json-helper.cjs which @vercel/nft misses.
  // node-postgres (from the @activities/pg workspace) is loaded through
  // dynamicImport, which the tracer cannot follow, so pg and its dependencies
  // are listed here; in an image built without that workspace these match
  // nothing.
  // The Bluesky stats card reads its Inter font files from node_modules at run
  // time (lib/services/bluesky/statsCardImage.ts), by a path the tracer cannot
  // see, so they are listed here too, with the font's licence (SIL OFL), which
  // has to travel with it.
  // The standalone copy takes the union of every route's trace, so these are
  // attached to one route that always exists rather than to all ~500: listing
  // them on every route made each trace carry ~6,500 extra files, which cost
  // about 1.6 GB of build memory and 400 MB of .nft.json in the image, for
  // the same standalone node_modules. The key is Turbopack's form: it is
  // matched as a substring of the app path including its leaf
  // (`app/api/v1/instance/route`). webpack matches the route path
  // (`/api/v1/instance`) instead, so under `next build --webpack` this key
  // matches nothing and pg would be missing from the image; the Dockerfile
  // checks for it after the build. test/next.config.test.ts fails if the route
  // moves or the key widens.
  outputFileTracingIncludes: {
    '/api/v1/instance/route': [
      './node_modules/sharp/**/*',
      './node_modules/@img/**/*',
      './node_modules/@google-cloud/**/*',
      './node_modules/@google-cloud/tasks/**/*',
      './node_modules/@aws-sdk/**/*',
      './node_modules/@smithy/**/*',
      './node_modules/nodemailer/**/*',
      './node_modules/resend/**/*',
      './node_modules/postal-mime/**/*',
      './node_modules/standardwebhooks/**/*',
      './node_modules/@stablelib/**/*',
      './node_modules/fast-sha256/**/*',
      './node_modules/@grpc/**/*',
      './node_modules/@js-sdsl/**/*',
      './node_modules/@protobufjs/**/*',
      './node_modules/@upstash/**/*',
      './node_modules/base64-js/**/*',
      './node_modules/bignumber.js/**/*',
      './node_modules/duplexify/**/*',
      './node_modules/end-of-stream/**/*',
      './node_modules/extend/**/*',
      './node_modules/gaxios/**/*',
      './node_modules/gcp-metadata/**/*',
      './node_modules/google-auth-library/**/*',
      './node_modules/google-gax/**/*',
      './node_modules/google-logging-utils/**/*',
      './node_modules/gtoken/**/*',
      './node_modules/jose/**/*',
      './node_modules/json-bigint/**/*',
      './node_modules/lodash.camelcase/**/*',
      './node_modules/long/**/*',
      './node_modules/neverthrow/**/*',
      './node_modules/object-hash/**/*',
      './node_modules/once/**/*',
      './node_modules/proto3-json-serializer/**/*',
      './node_modules/protobufjs/**/*',
      './node_modules/readable-stream/**/*',
      './node_modules/retry-request/**/*',
      './node_modules/stream-shift/**/*',
      './node_modules/uncrypto/**/*',
      './node_modules/util-deprecate/**/*',
      './node_modules/wrappy/**/*',
      './node_modules/pg/**/*',
      './node_modules/pg-cloudflare/**/*',
      './node_modules/pg-connection-string/**/*',
      './node_modules/pg-int8/**/*',
      './node_modules/pg-pool/**/*',
      './node_modules/pg-protocol/**/*',
      './node_modules/pg-types/**/*',
      './node_modules/pgpass/**/*',
      './node_modules/postgres-array/**/*',
      './node_modules/postgres-bytea/**/*',
      './node_modules/postgres-date/**/*',
      './node_modules/postgres-interval/**/*',
      './node_modules/split2/**/*',
      './node_modules/xtend/**/*',
      ...statsCardFontFiles().map((file) => `./${STATS_CARD_FONT_DIR}/${file}`),
      `./${STATS_CARD_FONT_LICENSE}`
    ]
  },
  // The migrations, their baseline SQL and the schema dumps stay out of the
  // standalone output: the server never runs a migration (`yarn migrate` does,
  // from a checkout or the Docker build stage, before `yarn build`), and its
  // startup check only reads the status through lib/database/migrate/status.ts,
  // which reads no file.
  outputFileTracingExcludes: {
    '/**/*': ['./migrations/**/*']
  },
  assetPrefix: '/activities',
  allowedDevOrigins:
    process.env.NODE_ENV === 'development' ? ['activities.local'] : undefined,
  serverExternalPackages: [
    '@aws-sdk/client-s3',
    '@aws-sdk/client-ses',
    '@google-cloud/firestore',
    '@google-cloud/tasks',
    '@keyv/redis',
    '@upstash/qstash',
    'bcrypt',
    'better-sqlite3',
    'fluent-ffmpeg',
    'got',
    'jsonld',
    'keyv',
    'nodemailer',
    'pg',
    'pino',
    'pino-pretty',
    'resend',
    'thread-stream',
    'web-push'
  ],
  generateBuildId() {
    return `activities-${Date.now()}`
  },
  sassOptions: {},
  images: {
    unoptimized: true,
    remotePatterns: getImageRemotePatterns()
  },
  async headers() {
    return [
      // The public embed widgets must be framable by third-party sites, so they
      // omit X-Frame-Options. The negative-lookahead rule below keeps DENY on
      // every other path (and avoids emitting a duplicate, conflicting header).
      {
        source: '/embed/:path*',
        headers: getStaticSecurityHeaders({ allowFraming: true })
      },
      {
        // Nameless catch-all with a negative lookahead so multi-segment paths
        // still receive the static security headers; only `/embed` and its
        // children (the framable widgets) are excluded.
        source: '/((?!embed(?:/|$)).*)',
        headers: getStaticSecurityHeaders()
      }
    ]
  },
  async rewrites() {
    return [
      {
        source: '/activities/_next/:path*',
        destination: '/_next/:path*'
      },
      // NodeInfo discovery and documents are served by the canonical
      // /api/nodeinfo/* handlers. Route the standard .well-known paths there
      // before the generic .well-known catch-all below so they win the match.
      {
        source: '/.well-known/nodeinfo/:path*',
        destination: '/api/nodeinfo/:path*'
      },
      {
        source: '/.wellknown/nodeinfo/:path*',
        destination: '/api/nodeinfo/:path*'
      },
      {
        source: '/.well-known/:path*',
        destination: '/api/well-known/:path*'
      },
      {
        source: '/.wellknown/:path*',
        destination: '/api/well-known/:path*'
      },
      {
        source: '/users/:path*',
        destination: '/api/users/:path*'
      },
      {
        source: '/inbox',
        destination: '/api/inbox'
      },
      {
        source: '/nodeinfo/:path*',
        destination: '/api/nodeinfo/:path*'
      },
      // Mastodon/OIDC clients hardcode the spec paths; the handlers live under
      // /api/oauth/* so route the standard paths there.
      {
        source: '/oauth/revoke',
        destination: '/api/oauth/revoke'
      },
      {
        source: '/oauth/userinfo',
        destination: '/api/oauth/userinfo'
      }
    ]
  },
  async redirects() {
    return [
      {
        // Match one trailing slash on every non-root path except the exact
        // registered Wahoo callback. Config redirects run before filesystem
        // routing, which includes Next's internal static asset routes.
        source: '/:path((?!api/v1/webhooks/wahoo/$).*)/',
        destination: '/:path',
        permanent: true
      }
    ]
  }
}
export default nextConfig
