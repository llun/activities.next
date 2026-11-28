'use client'

import { FC, useState } from 'react'

import { updateAdminDomainBareHandle } from '@/lib/client'
import { SettingsField } from '@/lib/components/admin/settings/SettingsField'
import { Frame } from '@/lib/components/surface/Frame'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Input } from '@/lib/components/ui/input'
import type { AdminDomainDetail } from '@/lib/services/domains/adminDomainTypes'

interface Props {
  domain: AdminDomainDetail
  onSaved: (domain: AdminDomainDetail) => void
}

/**
 * The domain page's Bluesky handle box: which admin's profile may use the
 * domain itself as its Bluesky handle. Empty leaves it to an admin's profile
 * on this domain.
 */
export const DomainBareHandleBox: FC<Props> = ({ domain, onSaved }) => {
  const [draft, setDraft] = useState(domain.blueskyBareHandleHolder ?? '')
  const [baseline, setBaseline] = useState(draft)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = domain.domain

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const next = await updateAdminDomainBareHandle(name, draft.trim() || null)
      const holder = next.blueskyBareHandleHolder ?? ''
      setDraft(holder)
      setBaseline(holder)
      setSaved(true)
      onSaved(next)
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Failed to save changes.'
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Frame
      form
      footer={
        <SaveBar
          actionLabel="Save handle holder"
          idleNote={
            <>
              Changes apply to <span className="wrap-anywhere">{name}</span>{' '}
              only.
            </>
          }
          dirty={draft.trim() !== baseline}
          saving={saving}
          saved={saved}
          error={error}
          onSave={() => void save()}
        />
      }
    >
      <SettingsField
        label="Holder"
        htmlFor="domain-bare-handle-holder"
        help={
          <>
            An admin’s profile as username@domain, on any domain this server
            serves. Leave empty to let an admin’s profile on{' '}
            <span className="wrap-anywhere">{name}</span> hold it.
          </>
        }
      >
        <Input
          id="domain-bare-handle-holder"
          value={draft}
          placeholder="username@domain"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setSaved(false)
            setDraft(event.target.value)
          }}
        />
      </SettingsField>
    </Frame>
  )
}
