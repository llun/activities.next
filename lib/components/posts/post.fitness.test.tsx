/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { ReactNode } from 'react'

import type { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote } from '@/lib/types/domain/status'

import { Post } from './post'
import { currentTime, status } from './post.testUtils'

vi.mock('./collapsible-content', () => ({
  CollapsibleContent: ({ children }: { children: ReactNode }) => (
    <div data-testid="collapsible-content">{children}</div>
  )
}))

vi.mock('./poll', () => ({
  Poll: () => null
}))

vi.mock('./attachments', () => ({
  Attachments: () => null
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

vi.mock('@/lib/client', () => ({
  bookmarkStatus: vi.fn(),
  undoBookmarkStatus: vi.fn(),
  deleteStatus: vi.fn(),
  likeStatus: vi.fn(),
  undoLikeStatus: vi.fn(),
  repostStatus: vi.fn(),
  undoRepostStatus: vi.fn(),
  updateStatusVisibility: vi.fn(),
  getRelationship: vi.fn().mockResolvedValue(null),
  mute: vi.fn(),
  unmute: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  createReport: vi.fn(),
  retryFitnessProcessing: vi.fn(),
  getFitnessProcessingState: vi.fn().mockResolvedValue(null),
  getTranslationCapability: vi.fn(),
  getTranslationLanguages: vi.fn(),
  translateStatus: vi.fn(),
  reactToStatus: vi.fn(),
  unreactFromStatus: vi.fn(),
  getCustomEmojis: vi.fn().mockResolvedValue([]),
  // QuoteCard loads the quoted status itself; a quoting status renders it.
  getStatusById: vi.fn().mockResolvedValue(null)
}))

describe('Post', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const fitnessBase = {
    id: 'fitness-1',
    fileName: 'strava-123.tcx',
    fileType: 'tcx' as const,
    mimeType: 'application/vnd.garmin.tcx+xml',
    bytes: 1024,
    url: '/api/v1/fitness-files/fitness-1',
    processingStatus: 'completed' as const
  }

  describe('fitness source file', () => {
    // `fitnessFile.url` serves the ORIGINAL upload, which still holds the ends a
    // privacy location trims off the route map and the route data, so
    // `GET /api/v1/fitness-files/:id` is owner-only. The card's file NAME is its
    // label and stays for every viewer; only the download goes.
    const fitnessStatus = { ...status, summary: null, fitness: fitnessBase }

    it('links the file for its owner', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor ?? undefined}
          status={fitnessStatus}
          onShowAttachment={vi.fn()}
        />
      )

      expect(
        screen.getByRole('link', { name: 'strava-123.tcx' })
      ).toHaveAttribute('href', '/api/v1/fitness-files/fitness-1')
    })

    it.each([
      {
        description: 'withholds the download from a signed-in viewer',
        currentActor: {
          id: 'https://activities.local/users/someone-else',
          username: 'someone-else',
          domain: 'activities.local'
        } as unknown as ActorProfile
      },
      {
        description: 'withholds the download from a logged-out reader',
        currentActor: undefined
      }
    ])('$description', ({ currentActor }: { currentActor?: ActorProfile }) => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={currentActor}
          status={fitnessStatus}
          onShowAttachment={vi.fn()}
        />
      )

      expect(screen.getByText('strava-123.tcx')).toBeInTheDocument()
      expect(
        screen.queryByRole('link', { name: 'strava-123.tcx' })
      ).not.toBeInTheDocument()
    })
  })

  it('renders a "View on Strava" source link from the fitness source URL', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            sourceUrl: 'https://www.strava.com/activities/123'
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    const link = screen.getByRole('link', { name: /View on Strava/i })
    expect(link).toHaveAttribute(
      'href',
      'https://www.strava.com/activities/123'
    )
  })

  it('does not render a source link when the URL uses an unsafe scheme', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            // eslint-disable-next-line no-script-url
            sourceUrl: 'javascript:alert(1)'
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    expect(
      screen.queryByRole('link', { name: /View on Strava|View source/i })
    ).not.toBeInTheDocument()
  })

  it('shows the staged processing progress while a fresh fitness file is still processing', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        currentActor={status.actor!}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            processingStatus: 'processing',
            processingStuck: false
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    expect(screen.getByText(/Processing the file/i)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Retry/i })
    ).not.toBeInTheDocument()
  })

  it('offers the owner a retry instead of an endless spinner once processing is stuck', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        currentActor={status.actor!}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            processingStatus: 'processing',
            processingStuck: true
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument()
    expect(
      screen.queryByText(/Processing the file|Waiting to process/i)
    ).not.toBeInTheDocument()
  })

  describe('a failed file', () => {
    const failedStatus = {
      ...status,
      summary: null,
      fitness: { ...fitnessBase, processingStatus: 'failed' as const }
    }

    it('gives the owner a standalone alert after the activity chip, not inside it', () => {
      const { container } = render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor!}
          status={failedStatus}
          onShowAttachment={vi.fn()}
        />
      )

      const alert = screen
        .getByText("Couldn't process this activity file")
        .closest('[data-slot="alert"]')
      expect(alert).not.toBeNull()
      const chip = container.querySelector('.rounded-lg.border.bg-background')
      expect(chip).not.toBeNull()
      expect(chip?.contains(alert as Node)).toBe(false)
      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument()
    })

    it('gives everyone else a quiet line, with no alert and no Retry', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={undefined}
          status={failedStatus}
          onShowAttachment={vi.fn()}
        />
      )

      expect(
        screen.getByText("Activity details aren't available.")
      ).toBeInTheDocument()
      expect(document.querySelector('[data-slot="alert"]')).toBeNull()
      expect(
        screen.queryByRole('button', { name: /Retry/i })
      ).not.toBeInTheDocument()
    })

    it("tells the owner when their card's file is done", () => {
      const { rerender } = render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor!}
          status={failedStatus}
          onShowAttachment={vi.fn()}
        />
      )
      expect(
        screen.queryByText(/Your activity is ready/)
      ).not.toBeInTheDocument()

      rerender(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor!}
          status={{
            ...failedStatus,
            fitness: { ...fitnessBase, processingStatus: 'completed' as const }
          }}
          onShowAttachment={vi.fn()}
        />
      )

      expect(
        screen.getByText(`Your activity is ready: ${fitnessBase.fileName}`)
      ).toHaveAttribute('role', 'status')
    })

    it("tells the owner when their card's waited-on file fails, by name", () => {
      const props = {
        host: 'activities.local',
        currentTime,
        currentActor: status.actor!,
        onShowAttachment: vi.fn()
      }
      const { rerender } = render(
        <Post
          {...props}
          status={{
            ...failedStatus,
            fitness: { ...fitnessBase, processingStatus: 'processing' as const }
          }}
        />
      )

      rerender(<Post {...props} status={failedStatus} />)

      expect(
        screen.getByText(
          `Couldn't process this activity file: ${fitnessBase.fileName}`
        )
      ).toHaveAttribute('role', 'status')
    })
  })

  describe('fitness route map failure', () => {
    // A missing route map is a degraded success: the activity parsed, the post
    // federated, the stats are real. It must not read as a failed post — the
    // whole reason the failure is recorded in `mapError` and not in
    // `processingStatus`.
    const mapFailedStatus = {
      ...status,
      summary: null,
      fitness: {
        ...fitnessBase,
        processingStatus: 'completed' as const,
        totalDistanceMeters: 11400,
        totalDurationSeconds: 9480,
        elevationGainMeters: 964,
        activityType: 'run',
        mapFailure: 'missing' as const
      }
    }

    it('offers the owner a retry that reads as a missing map, not a failed post', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor!}
          status={mapFailedStatus}
          onShowAttachment={vi.fn()}
        />
      )

      expect(
        screen.getByText(/route map image is missing/i)
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument()
      expect(
        screen.queryByText(/Couldn't process this activity file/i)
      ).not.toBeInTheDocument()
    })

    it('keeps the stats the activity did produce', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor!}
          status={mapFailedStatus}
          onShowAttachment={vi.fn()}
        />
      )

      // Reusing `processingStatus: 'failed'` for this would hide all of these.
      expect(screen.getByText('Distance')).toBeInTheDocument()
      expect(screen.getByText('Duration')).toBeInTheDocument()
    })

    it('does not claim there is no map when the previous one is still shown', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor!}
          status={{
            ...mapFailedStatus,
            fitness: {
              ...mapFailedStatus.fitness,
              mapFailure: 'stale' as const
            }
          }}
          onShowAttachment={vi.fn()}
        />
      )

      // A failed REgeneration keeps the map it could not replace. Saying it
      // "could not be generated" would read as "you have no map" when the truth
      // is that the old one — possibly predating a privacy location the owner
      // just added — is still on the post.
      expect(
        screen.getByText(
          /new one couldn't be made, so this is the previous one/i
        )
      ).toBeInTheDocument()
      expect(
        screen.queryByText(/route map image is missing/i)
      ).not.toBeInTheDocument()
    })

    it('says nothing to a viewer who is not the owner', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          status={mapFailedStatus}
          onShowAttachment={vi.fn()}
        />
      )

      // Someone else's missing image is not a reader's problem.
      expect(
        screen.queryByText(/route map image is missing/i)
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /Retry/i })
      ).not.toBeInTheDocument()
      expect(screen.getByText('Distance')).toBeInTheDocument()
    })
  })

  it('renders the labeled stat grid, type pill, and device for a completed fitness file', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            fileType: 'fit',
            fileName: '2025-05-27-skitour.fit',
            totalDistanceMeters: 11400,
            totalDurationSeconds: 9480,
            elevationGainMeters: 964,
            activityType: 'run',
            deviceManufacturer: 'garmin',
            deviceName: 'Fenix 7'
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    // File name and lowercase type pill.
    expect(screen.getByText('2025-05-27-skitour.fit')).toBeInTheDocument()
    expect(screen.getByText('fit')).toBeInTheDocument()
    // Stats render as labeled cells (label and value are separate elements,
    // not the old "Distance: <value>" inline text).
    expect(screen.getByText('Distance')).toBeInTheDocument()
    expect(screen.getByText('11.4 km')).toBeInTheDocument()
    expect(screen.getByText('Duration')).toBeInTheDocument()
    expect(screen.getByText('2:38:00')).toBeInTheDocument()
    // A run activity surfaces Pace (not Avg speed) via getFitnessPaceOrSpeed.
    expect(screen.getByText('Pace')).toBeInTheDocument()
    expect(screen.getByText('Elevation')).toBeInTheDocument()
    expect(screen.getByText('964 m')).toBeInTheDocument()
    // Recording device footer links to the brand.
    expect(screen.getByRole('link', { name: 'Fenix 7' })).toBeInTheDocument()
    // Screen-reader label replaces the dropped visible "Fitness" text.
    expect(screen.getByText('Fitness activity:')).toBeInTheDocument()
    // The old inline "Distance: <value>" treatment is gone.
    expect(screen.queryByText(/Distance:/)).not.toBeInTheDocument()
  })

  describe('View activity link', () => {
    const completed = {
      ...status,
      summary: null,
      fitness: { ...fitnessBase, totalDistanceMeters: 26200 }
    }

    it('links a finished activity in a feed to its page', () => {
      const onOpenStatus = vi.fn()
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          status={completed}
          onShowAttachment={vi.fn()}
          onOpenStatus={onOpenStatus}
        />
      )

      const link = screen.getByRole('link', { name: 'View activity' })
      expect(link.getAttribute('href')).toMatch(/^\/@/)
      // Told apart from the other cards' links by the activity's file name.
      expect(link).toHaveAccessibleDescription('strava-123.tcx')
      link.click()
      expect(onOpenStatus).toHaveBeenCalledWith(completed)
    })

    it('is not shown where the post cannot be opened (its own page)', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          status={completed}
          onShowAttachment={vi.fn()}
        />
      )

      expect(
        screen.queryByRole('link', { name: 'View activity' })
      ).not.toBeInTheDocument()
    })

    it('is not shown while the activity is still processing', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          status={{
            ...completed,
            fitness: {
              ...completed.fitness,
              processingStatus: 'processing' as const
            }
          }}
          onShowAttachment={vi.fn()}
          onOpenStatus={vi.fn()}
        />
      )

      expect(
        screen.queryByRole('link', { name: 'View activity' })
      ).not.toBeInTheDocument()
    })
  })

  it('surfaces Avg speed (not Pace) for a cycling activity', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            totalDistanceMeters: 26200,
            totalDurationSeconds: 3822,
            activityType: 'ride'
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    expect(screen.getByText('Avg speed')).toBeInTheDocument()
    expect(screen.getByText('24.7 km/h')).toBeInTheDocument()
    expect(screen.queryByText('Pace')).not.toBeInTheDocument()
  })

  describe('fitness gear', () => {
    const renderWithGear = (fitness: Record<string, unknown>) =>
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          status={{
            ...status,
            summary: null,
            fitness: { ...fitnessBase, ...fitness }
          }}
          onShowAttachment={vi.fn()}
        />
      )

    it('puts the gear on the meta line beside the date, not in the Distance cell', () => {
      renderWithGear({
        totalDistanceMeters: 42600,
        totalDurationSeconds: 3822,
        activityType: 'ride',
        gearId: 'gear-1',
        gearName: 'Moots'
      })

      const meta = screen.getByTestId('fitness-card-meta')
      expect(meta).toHaveTextContent('Gear: Moots')
      expect(meta.querySelector('time')).not.toBeNull()
      expect(screen.getByText('42.6 km')).toBeInTheDocument()
      expect(screen.queryByText('42.6 km · Moots')).not.toBeInTheDocument()
    })

    it.each([
      {
        description: 'no gear is attributed',
        gearId: null,
        gearName: null
      },
      {
        description: 'the gear name is blank',
        gearId: 'gear-1',
        gearName: '   '
      }
    ])('shows only the date when $description', ({ gearId, gearName }) => {
      renderWithGear({
        totalDistanceMeters: 42600,
        activityType: 'ride',
        gearId,
        gearName
      })

      expect(screen.getByText('42.6 km')).toBeInTheDocument()
      expect(screen.getByTestId('fitness-card-meta')).not.toHaveTextContent('·')
    })

    it('keeps a long gear name whole in its text and title', () => {
      // fitness_gears.name is a varchar(255): the full name must stay in the
      // DOM (and in the title) however long it is.
      const longName = 'M'.repeat(200)
      renderWithGear({
        totalDistanceMeters: 42600,
        activityType: 'ride',
        gearId: 'gear-1',
        gearName: longName
      })

      expect(screen.getByText(longName)).toHaveAttribute('title', longName)
    })

    it('shows the gear even when the activity has no distance', () => {
      renderWithGear({
        totalDurationSeconds: 3822,
        gearId: 'gear-1',
        gearName: 'Moots'
      })

      expect(screen.getByTestId('fitness-card-meta')).toHaveTextContent('Moots')
      expect(screen.queryByText('Distance')).not.toBeInTheDocument()
    })
  })

  it('heads the card with the activity type, the file name a muted second line', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: { ...fitnessBase, activityType: 'ride' }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    const headline = screen.getByText('Ride', { selector: 'p' })
    expect(headline).toHaveClass('font-semibold')
    expect(headline).toHaveTextContent('Fitness activity: Ride')
    const fileName = screen.getByText(fitnessBase.fileName as string)
    expect(fileName).toHaveClass('text-muted-foreground', 'font-mono')
  })

  it('puts the date, gear and file on full rows under the first row on a phone', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            activityType: 'ride',
            gearId: 'gear-1',
            gearName: 'Moots'
          }
        }}
        onShowAttachment={vi.fn()}
        onOpenStatus={vi.fn()}
      />
    )

    // Row one, in reading order: the sport, the link, the file type.
    const inOrder = [
      screen.getByText('Ride', { selector: 'p' }),
      screen.getByRole('link', { name: 'View activity' }),
      screen.getByText(fitnessBase.fileType as string),
      screen.getByTestId('fitness-card-meta'),
      screen.getByText(fitnessBase.fileName as string)
    ]
    for (const [index, element] of inOrder.slice(1).entries()) {
      expect(
        inOrder[index].compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
    // jsdom lays nothing out. Up to `sm` the card has no third column, so the
    // last two take the rest of the width, and row one is a line that wraps:
    // the link and file type drop under a long sport, which is never cut.
    const firstRow = inOrder[0].parentElement!
    expect(firstRow).toHaveClass('flex', 'flex-wrap', 'sm:contents')
    expect(firstRow).toContainElement(inOrder[1])
    expect(firstRow).toContainElement(inOrder[2])
    expect(inOrder[0]).toHaveClass('sm:truncate')
    expect(inOrder[0]).not.toHaveClass('truncate')
    expect(firstRow.parentElement).toHaveClass('grid-cols-[auto_minmax(0,1fr)]')
    for (const row of inOrder.slice(3)) {
      expect(row.parentElement).toBe(firstRow.parentElement)
      expect(row).toHaveClass('col-start-2')
    }
  })

  it('drops stat cells whose metric the file does not provide', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            // Only distance is present: no duration/elevation, and pace/speed
            // needs both distance and duration, so those cells are dropped.
            totalDistanceMeters: 5000
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    expect(screen.getByText('Distance')).toBeInTheDocument()
    expect(screen.getByText('5.00 km')).toBeInTheDocument()
    expect(screen.queryByText('Duration')).not.toBeInTheDocument()
    expect(screen.queryByText('Elevation')).not.toBeInTheDocument()
    expect(screen.queryByText('Pace')).not.toBeInTheDocument()
    expect(screen.queryByText('Avg speed')).not.toBeInTheDocument()
  })

  it('omits the stat grid entirely when no metrics are available but still shows the device', () => {
    render(
      <Post
        host="activities.local"
        currentTime={currentTime}
        status={{
          ...status,
          summary: null,
          fitness: {
            ...fitnessBase,
            // Completed, but nothing measurable parsed out of the file.
            deviceManufacturer: 'garmin',
            deviceName: 'Fenix 7'
          }
        }}
        onShowAttachment={vi.fn()}
      />
    )

    // No stat grid at all.
    expect(screen.queryByText('Distance')).not.toBeInTheDocument()
    expect(screen.queryByText('Duration')).not.toBeInTheDocument()
    expect(screen.queryByText('Elevation')).not.toBeInTheDocument()
    // The file row and the decoupled device footer still render.
    expect(screen.getByText('strava-123.tcx')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Fenix 7' })).toBeInTheDocument()
  })

  describe('the recording device', () => {
    const withDevice = (
      fitness: Partial<NonNullable<StatusNote['fitness']>> = {}
    ) => ({
      ...status,
      summary: null,
      fitness: {
        ...fitnessBase,
        deviceManufacturer: 'garmin',
        deviceName: 'Fenix 7',
        ...fitness
      }
    })

    it('links the owner to the device page', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor ?? undefined}
          status={withDevice({
            deviceGearId: 'device-1',
            deviceGearName: 'the Fenix'
          })}
          onShowAttachment={vi.fn()}
        />
      )

      // The row's editable name wins, and the link is same-origin.
      expect(screen.getByRole('link', { name: 'the Fenix' })).toHaveAttribute(
        'href',
        '/fitness/gear/device-1'
      )
    })

    it.each([
      {
        // The case that actually matters: a SIGNED-IN viewer looking at
        // someone else's ride. `/fitness/gear/<id>` is owner-scoped, so a link
        // there 404s for them.
        description: 'a signed-in viewer who is not the owner',
        currentActor: {
          id: 'https://activities.local/users/someone-else',
          username: 'someone-else',
          domain: 'activities.local'
        } as unknown as ActorProfile
      },
      {
        description: 'a logged-out reader',
        currentActor: undefined
      }
    ])(
      'keeps the manufacturer link for $description',
      ({ currentActor }: { currentActor?: ActorProfile }) => {
        render(
          <Post
            host="activities.local"
            currentTime={currentTime}
            currentActor={currentActor}
            status={withDevice({
              deviceGearId: 'device-1',
              deviceGearName: 'the Fenix'
            })}
            onShowAttachment={vi.fn()}
          />
        )

        expect(screen.getByRole('link', { name: 'the Fenix' })).toHaveAttribute(
          'href',
          'https://www.garmin.com'
        )
      }
    )

    it('renders the Via: line for a renamed device the brand map cannot resolve', () => {
      render(
        <Post
          host="activities.local"
          currentTime={currentTime}
          currentActor={status.actor ?? undefined}
          status={withDevice({
            deviceManufacturer: undefined,
            deviceName: undefined,
            deviceGearId: 'device-1',
            deviceGearName: 'My phone'
          })}
          onShowAttachment={vi.fn()}
        />
      )

      expect(screen.getByText('Via:')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'My phone' })).toHaveAttribute(
        'href',
        '/fitness/gear/device-1'
      )
    })
  })
})
