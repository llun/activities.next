import { Activity, Globe, Shield } from 'lucide-react'
import Image from 'next/image'
import { FC } from 'react'

import { getBrandAssetSrc } from '@/lib/utils/getBrandAssetSrc'

interface LandingHeroProps {
  serviceName: string
  /** Set on a domain that sells a plan, with its own description. */
  paidDomain?: { description: string } | null
}

/**
 * Left column of the logged-out landing when the server has no public posts to
 * preview: a copy-light brand hero on the Activity-orange ground with the
 * signature dual-tint orange gradient and a watermark sparrow mark.
 */
export const LandingHero: FC<LandingHeroProps> = ({
  serviceName,
  paidDomain
}) => {
  // Absolute URL on the canonical origin (ACTIVITIES_HOST) so the logo resolves
  // even when this landing page is served on a CDN alias domain. In `next dev`
  // it stays root-relative so it loads from the browser's origin.
  const logoSrc = getBrandAssetSrc('/logo.png')
  return (
    <div
      className="relative flex h-full min-h-[60vh] flex-col justify-between overflow-hidden px-7 py-10 text-white sm:px-14 sm:py-14"
      // The darker orange behind text (--primary-fill, 4.69:1 with white). The
      // top-left glow sits under the 20px service name, which is not large
      // text, so it stays at 39.5 % lightness (4.61:1). With the watermark
      // below only darkening, every line of full-white text clears 4.5:1.
      style={{
        backgroundColor: 'var(--primary-fill)',
        backgroundImage:
          'radial-gradient(700px 420px at 18% 8%, hsl(24 95% 39.5%), transparent 60%),' +
          'radial-gradient(680px 520px at 100% 100%, hsl(24 95% 38%), transparent 55%)'
      }}
    >
      {/* Oversized faint mark, watermark style. Multiply only ever darkens the
          orange under it, so the white text it reaches stays at 4.5:1 or
          more; a plain faint copy of the near-white logo would lighten it. */}
      <Image
        src={logoSrc}
        alt=""
        aria-hidden="true"
        width={540}
        height={540}
        loading="eager"
        className="pointer-events-none absolute -bottom-32 -right-32 h-auto w-[360px] select-none opacity-[0.12] mix-blend-multiply sm:w-[540px]"
      />

      <div className="relative flex items-center gap-3">
        <Image
          src={logoSrc}
          alt=""
          aria-hidden="true"
          width={44}
          height={44}
          className="h-11 w-11 rounded-[22.5%] object-contain ring-2 ring-white/70"
        />
        <span className="text-xl font-semibold tracking-tight">
          {serviceName}
        </span>
      </div>

      <div className="relative mt-10">
        <h1 className="text-[34px] font-semibold leading-[1.05] tracking-[-0.02em] sm:text-[52px]">
          See what&apos;s
          <br />
          happening next.
        </h1>
        <p className="mt-4 max-w-sm text-[15px] leading-[1.5] text-white sm:text-[17px]">
          {paidDomain
            ? paidDomain.description || 'Posts and fitness activity.'
            : 'Posts and fitness activity, on a server you own.'}
        </p>
      </div>

      <div className="relative mt-10 flex items-center gap-5 text-[13px] text-white">
        <span className="inline-flex items-center gap-1.5">
          <Globe className="size-[15px]" /> Fediverse
        </span>
        {paidDomain ? null : (
          <span className="inline-flex items-center gap-1.5">
            <Shield className="size-[15px]" /> Self-hosted
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <Activity className="size-[15px]" /> Fitness
        </span>
      </div>
    </div>
  )
}
