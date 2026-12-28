import Image from 'next/image'
import Link from 'next/link'

import { PRODUCT_NAME } from '@/lib/services/domains/domainDisplayName'

interface LogoProps {
  showText?: boolean
  size?: 'sm' | 'md' | 'lg'
  className?: string
  // The visited domain's own name (`getDomainOwnName`), read on the server.
  // Without one the logo says "Activities".
  name?: string | null
  // Server callers can pass an absolute URL (e.g. built from ACTIVITIES_HOST) so
  // the logo resolves against the canonical origin behind a CDN alias. Client
  // callers omit it and use the root-relative default.
  src?: string
  onNavigate?: () => void
}

const sizes = {
  sm: 'text-lg',
  md: 'text-xl',
  lg: 'text-2xl'
}

export function Logo({
  showText = true,
  size = 'md',
  className = '',
  name,
  src = '/logo-nav.png',
  onNavigate
}: LogoProps) {
  const label = name || PRODUCT_NAME
  return (
    <Link
      href="/"
      onClick={onNavigate}
      aria-label={`${label} home`}
      // A long name is cut short instead of pushing out what stands beside it.
      className={`inline-flex min-w-0 items-center gap-2 font-semibold tracking-tight ${sizes[size]} ${className}`}
    >
      <Image
        src={src}
        alt=""
        aria-hidden="true"
        width={32}
        height={32}
        className="h-8 w-8 shrink-0 object-contain"
      />
      {showText && <span className="truncate">{label}</span>}
    </Link>
  )
}
