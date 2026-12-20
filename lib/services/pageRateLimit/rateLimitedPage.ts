import { THEME_INIT_SCRIPT } from '@/lib/components/theme/theme-core'
import { signInHref } from '@/lib/utils/signInHref'

// The `ErrorPageCard` look (lib/components/error-page-card.tsx) as one static
// document: proxy.ts answers with it, so a refused request renders no React and
// reads no database. Its tokens and wording are copies;
// rateLimitedPage.test.ts fails when they drift.
export const RATE_LIMITED_PAGE_TOKENS = {
  light: {
    '--background': 'hsl(0 0% 100%)',
    '--foreground': 'hsl(0 0% 3.9%)',
    '--card': 'hsl(0 0% 98%)',
    '--muted-foreground': 'hsl(0 0% 43%)',
    '--border': 'hsl(0 0% 89.8%)',
    '--primary': 'hsl(24 95% 46%)',
    '--primary-fill': 'hsl(24 95% 39%)',
    '--primary-fill-hover': 'hsl(24 95% 35%)',
    '--primary-edge': 'hsl(24 95% 28%)',
    '--primary-foreground': 'hsl(0 0% 100%)',
    '--ring': 'hsl(24 95% 46%)',
    '--radius-ctl': '2px',
    '--control-h': '2.25rem'
  },
  dark: {
    '--background': 'hsl(0 0% 3.9%)',
    '--foreground': 'hsl(0 0% 98%)',
    '--card': 'hsl(0 0% 9%)',
    '--muted-foreground': 'hsl(0 0% 63.9%)',
    '--border': 'hsl(0 0% 18%)'
  }
}

const toDeclarations = (tokens: Record<string, string>) =>
  Object.entries(tokens)
    .map(([name, value]) => `${name}:${value}`)
    .join(';')

const STYLES = `
:root{${toDeclarations(RATE_LIMITED_PAGE_TOKENS.light)}}
.dark{${toDeclarations(RATE_LIMITED_PAGE_TOKENS.dark)}}
*{box-sizing:border-box;margin:0}
body{background:var(--background);color:var(--foreground);font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased}
main{display:flex;min-height:100vh;min-height:100dvh;align-items:center;justify-content:center;padding:16px}
.card{display:flex;width:100%;flex-direction:column;align-items:center;border:1px solid var(--border);background:var(--card);padding:28px 22px;text-align:center}
.reason,.meta{color:var(--muted-foreground);font:12px/16px ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace}
.reason{border:1px solid var(--border);border-radius:var(--radius-ctl);background:var(--background);padding:4px 10px}
.code{margin-top:14px;color:var(--primary);font-size:76px;font-weight:600;line-height:1;letter-spacing:-.03em}
h1{margin-top:12px;font-size:20px;font-weight:600;line-height:1.25;letter-spacing:-.01em;text-wrap:pretty}
.body{margin-top:10px;max-width:380px;color:var(--muted-foreground);font-size:14px;line-height:1.6;text-wrap:pretty}
a{display:flex;width:100%;height:var(--control-h);align-items:center;justify-content:center;margin-top:24px;border:1px solid var(--primary-edge);border-radius:var(--radius-ctl);background:var(--primary-fill);box-shadow:inset 0 calc(var(--edge-w,2px)*-1) 0 var(--primary-edge);color:var(--primary-foreground);padding:0 16px;font-size:14px;font-weight:500;text-decoration:none}
a:active{--edge-w:1px;transform:translateY(1px)}
a:hover{background:var(--primary-fill-hover)}
a:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.meta{width:100%;margin-top:22px;border-top:1px solid var(--border);padding-top:16px}
@media (pointer:coarse){:root{--control-h:2.5rem}}
@media (min-width:640px){main{padding:24px}.card{max-width:480px;padding:44px 40px}.code{margin-top:18px;font-size:112px}h1{margin-top:16px;font-size:24px}.body{font-size:15px}a{width:auto}.meta{margin-top:28px}}
`

interface RateLimitedPageParams {
  retryAfterSeconds: number
  /** The page to come back to after signing in. */
  path: string
  /** An embed sits in another site's frame, which sign-in refuses to open in. */
  embedded: boolean
  nonce: string | null
}

export const getRateLimitedPage = ({
  retryAfterSeconds,
  path,
  embedded,
  nonce
}: RateLimitedPageParams): string => {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60))
  const wait = minutes === 1 ? '1 minute' : `${minutes} minutes`
  // signInHref percent-encodes the path, so nothing in it can end the attribute.
  const link = embedded
    ? `href="${signInHref(null)}" target="_blank" rel="noopener"`
    : `href="${signInHref(path)}"`

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Too many requests</title>
<style>${STYLES}</style>
${nonce ? `<script nonce="${nonce}">${THEME_INIT_SCRIPT}</script>` : ''}
</head>
<body>
<main>
<div class="card">
<div class="reason">Rate limited</div>
<div class="code">429</div>
<h1>Too many requests</h1>
<p class="body">You have opened a lot of pages in a short time. Try again in ${wait}, or sign in to keep browsing.</p>
<a ${link}>Sign in</a>
<div class="meta">429 · rate limited</div>
</div>
</main>
</body>
</html>`
}
