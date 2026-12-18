'use client'

import { FC, useEffect, useRef, useState } from 'react'

import {
  FitnessGeneralSettingsResponse,
  getFitnessGeneralSettings,
  regenerateFitnessMaps,
  updateFitnessGeneralSettings
} from '@/lib/client'
import {
  PrivacyLocationInput,
  PrivacyLocationsCopy,
  PrivacyLocationsEditor,
  PrivacyLocationsFooterContext,
  PrivacyLocationsSaveError
} from '@/lib/components/privacy-locations/PrivacyLocationsEditor'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { SavedIndicator } from '@/lib/components/surface/SaveBar'
import { Section } from '@/lib/components/surface/Section'
import { Button } from '@/lib/components/ui/button'
import { Switch } from '@/lib/components/ui/switch'
import {
  sanitizePrivacyLocationSettings,
  sanitizePrivacyRadiusMeters
} from '@/lib/services/fitness-files/privacy'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

interface Props {
  /** Which map backend renders the location picker. */
  mapProvider: PublicMapProvider
}

const CAPTION_AVERAGES_SAVE_FAILED =
  'Failed to update the ride caption setting.'

const FITNESS_COPY: PrivacyLocationsCopy = {
  saved: 'Fitness privacy location settings saved.',
  cleared: 'Fitness privacy location settings cleared.',
  clearTitle: 'Clear all privacy locations?',
  clearConsequence:
    'Every place is removed, so routes that start or finish there show their whole line again.',
  saveFailed: 'Failed to save fitness privacy location settings',
  saveButton: 'Save privacy locations',
  hideRadiusHelp:
    'When a route starts or finishes here, that end is hidden from other viewers until it leaves the area and has covered this distance. The middle of a route is never cut, so a route that later passes back through the area stays visible.'
}

const toResponsePrivacyLocations = (
  data: FitnessGeneralSettingsResponse
): PrivacyLocationInput[] => {
  const locations = sanitizePrivacyLocationSettings(data.privacyLocations)

  if (locations.length > 0) {
    return locations
  }

  const latitude = data.privacyHomeLatitude
  const longitude = data.privacyHomeLongitude
  const hideRadiusMeters = sanitizePrivacyRadiusMeters(
    data.privacyHideRadiusMeters
  )

  if (
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    hideRadiusMeters > 0
  ) {
    return [
      {
        latitude,
        longitude,
        hideRadiusMeters
      }
    ]
  }

  return []
}

/**
 * The Fitness privacy page: the shared locations editor wired to the fitness
 * general settings, plus the regenerate-maps footer and the route description
 * switch, which only Fitness has.
 */
export const FitnessPrivacyLocationSettings: FC<Props> = ({ mapProvider }) => {
  const [isEditingDisabled, setIsEditingDisabled] = useState(true)
  const [generateRouteDescription, setGenerateRouteDescription] =
    useState(false)
  const [isSavingRouteDescription, setIsSavingRouteDescription] =
    useState(false)
  // The regenerate button's busy state lives in the editor's footer context;
  // the route description switch is outside it, so the handler mirrors it here
  // to keep that switch locked while the maps are being queued.
  const [isRegeneratingMaps, setIsRegeneratingMaps] = useState(false)
  const [routeDescriptionSaved, setRouteDescriptionSaved] = useState(false)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [routeDescriptionError, setRouteDescriptionError] = useState<
    string | null
  >(null)
  const [captionAverages, setCaptionAverages] = useState(false)
  const [isSavingCaptionAverages, setIsSavingCaptionAverages] = useState(false)
  const [captionAveragesSaved, setCaptionAveragesSaved] = useState(false)
  const captionSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [captionAveragesError, setCaptionAveragesError] = useState<
    string | null
  >(null)

  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current)
      if (captionSavedTimer.current) clearTimeout(captionSavedTimer.current)
    },
    []
  )

  const load = async (): Promise<PrivacyLocationInput[]> => {
    const data = await getFitnessGeneralSettings()
    setGenerateRouteDescription(Boolean(data.generateRouteDescription))
    setCaptionAverages(Boolean(data.captionAverages))
    return toResponsePrivacyLocations(data)
  }

  const save = async (
    locations: PrivacyLocationInput[]
  ): Promise<PrivacyLocationInput[]> => {
    const { ok, data } = await updateFitnessGeneralSettings({
      privacyLocations: locations
    })

    if (!ok) {
      throw new PrivacyLocationsSaveError(
        data?.error || FITNESS_COPY.saveFailed
      )
    }

    if (data.generateRouteDescription !== undefined) {
      setGenerateRouteDescription(Boolean(data.generateRouteDescription))
    }
    return toResponsePrivacyLocations(data)
  }

  const handleRegenerateOldStatusMaps = async ({
    setBusy,
    setError,
    setMessage
  }: PrivacyLocationsFooterContext) => {
    setError(null)
    setMessage(null)
    setBusy(true)
    setIsRegeneratingMaps(true)

    try {
      const { ok, data } = await regenerateFitnessMaps()

      if (!ok) {
        setError(data.error || 'Failed to queue map regeneration job.')
        return
      }

      const queuedCount =
        typeof data.queuedCount === 'number' ? data.queuedCount : 0
      if (queuedCount === 0) {
        setMessage('No older posts are waiting for new maps.')
      } else {
        setMessage(
          `Queued new maps for ${queuedCount} older ${queuedCount === 1 ? 'post' : 'posts'}.`
        )
      }
    } catch {
      setError('Failed to queue map regeneration job.')
    } finally {
      setBusy(false)
      setIsRegeneratingMaps(false)
    }
  }

  const handleToggleCaptionAverages = async (checked: boolean) => {
    setCaptionAveragesError(null)
    setCaptionAveragesSaved(false)
    if (captionSavedTimer.current) clearTimeout(captionSavedTimer.current)
    setCaptionAverages(checked)
    setIsSavingCaptionAverages(true)

    try {
      const { ok, data } = await updateFitnessGeneralSettings({
        captionAverages: checked
      })

      if (!ok) {
        setCaptionAverages(!checked)
        setCaptionAveragesError(data?.error || CAPTION_AVERAGES_SAVE_FAILED)
        return
      }

      setCaptionAverages(Boolean(data.captionAverages))
      setCaptionAveragesSaved(true)
      captionSavedTimer.current = setTimeout(
        () => setCaptionAveragesSaved(false),
        2000
      )
    } catch {
      setCaptionAverages(!checked)
      setCaptionAveragesError(CAPTION_AVERAGES_SAVE_FAILED)
    } finally {
      setIsSavingCaptionAverages(false)
    }
  }

  const handleToggleRouteDescription = async (checked: boolean) => {
    setRouteDescriptionError(null)
    setRouteDescriptionSaved(false)
    if (savedTimer.current) clearTimeout(savedTimer.current)
    setGenerateRouteDescription(checked)
    setIsSavingRouteDescription(true)

    try {
      const { ok, data } = await updateFitnessGeneralSettings({
        generateRouteDescription: checked
      })

      if (!ok) {
        setGenerateRouteDescription(!checked)
        setRouteDescriptionError(
          data?.error || 'Failed to update route description setting.'
        )
        return
      }

      setGenerateRouteDescription(Boolean(data.generateRouteDescription))
      setRouteDescriptionSaved(true)
      savedTimer.current = setTimeout(
        () => setRouteDescriptionSaved(false),
        2000
      )
    } catch {
      setGenerateRouteDescription(!checked)
      setRouteDescriptionError('Failed to update route description setting.')
    } finally {
      setIsSavingRouteDescription(false)
    }
  }

  return (
    <div className="space-y-6">
      <Section
        title="Privacy location"
        description="Trim the start and finish of your routes around your saved privacy locations, on your activity maps and generated route images. Route heatmaps are not trimmed: hiding the ends there would leave a gap that points at the location just as clearly."
      >
        <PrivacyLocationsEditor
          mapProvider={mapProvider}
          load={load}
          save={save}
          copy={FITNESS_COPY}
          mapIdPrefix="fitness-privacy"
          onEditingDisabledChange={setIsEditingDisabled}
          footer={(context) => (
            <FormRow
              label="Maps on older posts"
              hint="Redraw the maps of posts made before your privacy locations changed."
            >
              {({ describedBy }) => (
                <Button
                  variant="outline"
                  aria-describedby={describedBy}
                  onClick={() => handleRegenerateOldStatusMaps(context)}
                  disabled={context.disabled || context.busy}
                >
                  {context.busy
                    ? 'Queueing regeneration…'
                    : 'Redraw maps of older posts'}
                </Button>
              )}
            </FormRow>
          )}
        />
      </Section>

      <Section
        title="Route map description"
        description="Configure accessibility descriptions for your activity route maps."
        actions={<SavedIndicator saved={routeDescriptionSaved} />}
      >
        <Frame form>
          <FormRow
            label="Generate AI route description"
            htmlFor="generate-route-description"
            hint="Automatically generate an alt-text description of the route using AI when activity maps are created or regenerated. Off by default."
            inline
          >
            {({ describedBy }) => (
              <Switch
                id="generate-route-description"
                aria-describedby={describedBy}
                checked={generateRouteDescription}
                onCheckedChange={handleToggleRouteDescription}
                disabled={
                  isEditingDisabled ||
                  isSavingRouteDescription ||
                  isRegeneratingMaps
                }
              />
            )}
          </FormRow>
        </Frame>

        {routeDescriptionError ? <Alert title={routeDescriptionError} /> : null}
      </Section>

      <Section
        title="Ride posts"
        description="New ride posts are captioned with the distance, time and climbing, and their route map shows the elevation under it."
        actions={<SavedIndicator saved={captionAveragesSaved} />}
      >
        <Frame form>
          <FormRow
            label="Add averages to the caption"
            htmlFor="caption-averages"
            hint="Adds average speed, power and heart rate to the caption of new ride posts. Off by default. Posts already published keep their caption."
            inline
          >
            {({ describedBy }) => (
              <Switch
                id="caption-averages"
                aria-describedby={describedBy}
                checked={captionAverages}
                onCheckedChange={handleToggleCaptionAverages}
                disabled={isEditingDisabled || isSavingCaptionAverages}
              />
            )}
          </FormRow>
        </Frame>

        {captionAveragesError ? <Alert title={captionAveragesError} /> : null}
      </Section>
    </div>
  )
}
