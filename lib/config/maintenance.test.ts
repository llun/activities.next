import {
  DEFAULT_QUEUE_RETENTION_DAYS,
  getMaintenanceConfig
} from '@/lib/config/maintenance'

describe('getMaintenanceConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('runs sweeps on in-process timers and keeps queue jobs 15 days by default', () => {
    vi.stubEnv('ACTIVITIES_MAINTENANCE_SCHEDULE', '')
    vi.stubEnv('ACTIVITIES_QUEUE_RETENTION_DAYS', '')

    expect(getMaintenanceConfig()).toEqual({
      schedule: 'internal',
      queueRetentionDays: DEFAULT_QUEUE_RETENTION_DAYS
    })
    expect(DEFAULT_QUEUE_RETENTION_DAYS).toBe(15)
  })

  it('reads an external schedule and a retention in days', () => {
    vi.stubEnv('ACTIVITIES_MAINTENANCE_SCHEDULE', 'external')
    vi.stubEnv('ACTIVITIES_QUEUE_RETENTION_DAYS', '30')

    expect(getMaintenanceConfig()).toEqual({
      schedule: 'external',
      queueRetentionDays: 30
    })
  })

  it.each(['0', '-3', '1.5', 'two', '3651'])(
    'falls back to the default retention for %s and says why',
    (value) => {
      vi.stubEnv('ACTIVITIES_QUEUE_RETENTION_DAYS', value)
      const onInvalid = vi.fn()

      expect(getMaintenanceConfig({ onInvalid }).queueRetentionDays).toBe(
        DEFAULT_QUEUE_RETENTION_DAYS
      )
      expect(onInvalid).toHaveBeenCalledWith(
        expect.stringContaining('ACTIVITIES_QUEUE_RETENTION_DAYS')
      )
    }
  )

  it('keeps the internal schedule for an unknown value and says why', () => {
    vi.stubEnv('ACTIVITIES_MAINTENANCE_SCHEDULE', 'cron')
    const onInvalid = vi.fn()

    expect(getMaintenanceConfig({ onInvalid }).schedule).toBe('internal')
    expect(onInvalid).toHaveBeenCalledWith(
      expect.stringContaining('ACTIVITIES_MAINTENANCE_SCHEDULE')
    )
  })
})
