import { buttonVariants } from '@/lib/components/ui/button'
import { cn } from '@/lib/utils'

import {
  ERROR_ACTION_PRIMARY_CLASS,
  ERROR_ACTION_SECONDARY_CLASS
} from './errorActionClasses'

describe('error action classes', () => {
  it('match the kit button they stand in for', () => {
    expect(ERROR_ACTION_PRIMARY_CLASS).toBe(
      cn(buttonVariants({ variant: 'default' }))
    )
    expect(ERROR_ACTION_SECONDARY_CLASS).toBe(
      cn(buttonVariants({ variant: 'outline' }))
    )
  })
})
