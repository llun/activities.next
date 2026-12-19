import { Star } from 'lucide-react'
import { FC } from 'react'

import { Badge } from '@/lib/components/ui/badge'
import { cn } from '@/lib/utils'

interface Props {
  /** The species' number on the life list (see `findLifeListSpecies`). */
  number: number
  className?: string
}

/**
 * "Lifer #N": a species' place on its owner's life list, in the order of
 * first sightings. Shown on the species page and beside the subject caption
 * of the post that first shows the species.
 */
export const LiferTag: FC<Props> = ({ number, className }) => (
  <Badge
    tone="primary"
    className={cn('shrink-0 align-middle font-sans', className)}
    title={`Species number ${number.toLocaleString('en-US')} on the life list`}
  >
    <Star className="size-3 fill-current" aria-hidden="true" />
    Lifer #{number.toLocaleString('en-US')}
  </Badge>
)
