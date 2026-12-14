'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { FC, useEffect } from 'react'

import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Select } from '@/lib/components/ui/select'

interface ActorSelectorProps {
  actors: Array<{
    id: string
    username: string
    domain: string
    name?: string | null
  }>
  selectedActorId: string
}

export const ActorSelector: FC<ActorSelectorProps> = ({
  actors,
  selectedActorId
}) => {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const requested = searchParams.get('actorId')

  // The page falls back to the signed-in profile when `?actorId=` names none
  // of the account's profiles: put the profile actually shown back in the
  // address, so a reload or a shared link opens the same one.
  useEffect(() => {
    if (requested !== null && requested !== selectedActorId) {
      router.replace(
        `${pathname}?actorId=${encodeURIComponent(selectedActorId)}`,
        { scroll: false }
      )
    }
  }, [requested, selectedActorId, pathname, router])

  if (actors.length <= 1) return null

  return (
    <Frame form>
      <FormRow
        label="Profile"
        htmlFor="actorSelect"
        hint="These settings apply to the selected profile only."
      >
        {({ describedBy }) => (
          <>
            <Select
              id="actorSelect"
              aria-describedby={describedBy}
              value={selectedActorId}
              onChange={(e) => {
                const actorId = encodeURIComponent(e.target.value)
                router.replace(`${pathname}?actorId=${actorId}`, {
                  scroll: false
                })
              }}
            >
              {actors.map((actorItem) => (
                <option key={actorItem.id} value={actorItem.id}>
                  @{actorItem.username}@{actorItem.domain}
                  {actorItem.name ? ` (${actorItem.name})` : ''}
                </option>
              ))}
            </Select>
            <input type="hidden" name="actorId" value={selectedActorId} />
          </>
        )}
      </FormRow>
    </Frame>
  )
}
