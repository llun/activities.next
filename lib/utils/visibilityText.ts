import type { MastodonVisibility } from '@/lib/utils/getVisibility'

// The one wording for each visibility: its name and the one-line hint every
// visibility picker shows under it (the composer's chip, the post menu's
// "Change visibility", Settings' posting privacy). Change it here only.

export const VISIBILITY_LABELS: Record<MastodonVisibility, string> = {
  public: 'Public',
  unlisted: 'Unlisted',
  private: 'Followers',
  direct: 'Direct'
}

export const VISIBILITY_HINTS: Record<MastodonVisibility, string> = {
  public: 'Visible to everyone, shown in public timelines',
  unlisted: 'Visible to everyone, hidden from public timelines',
  private: 'Visible to your followers only',
  direct: 'Visible only to mentioned people'
}

export const VISIBILITY_ORDER: MastodonVisibility[] = [
  'public',
  'unlisted',
  'private',
  'direct'
]
